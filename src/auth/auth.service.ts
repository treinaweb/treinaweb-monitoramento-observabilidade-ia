import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { logEvent } from '../logging/events.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PasswordHasher } from '../users/password-hasher.js';
import { AccessTokenPayload } from './authenticated-user.js';
import { generateRefreshToken, hashRefreshToken } from './refresh-token.js';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

type TokenOwner = Pick<AccessTokenPayload, 'email' | 'role'> & { id: string };

type RotationResult =
  | { ok: true; user: TokenOwner; refreshToken: string }
  | { ok: false; reason: 'unknown' }
  | { ok: false; reason: 'expired'; userId: string }
  | { ok: false; reason: 'reused'; userId: string; revokedCount: number };

const DEFAULT_REFRESH_TOKEN_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function refreshTokenTtlMs(): number {
  const raw = process.env.REFRESH_TOKEN_TTL_DAYS;
  const days = raw ? Number(raw) : DEFAULT_REFRESH_TOKEN_TTL_DAYS;
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error('REFRESH_TOKEN_TTL_DAYS deve ser um inteiro positivo');
  }
  return days * DAY_MS;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  // Hash de referência para e-mail inexistente: mantém o custo do argon2
  // nos dois caminhos do login. Calculado uma vez, com as mesmas opções.
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasher,
    private readonly jwtService: JwtService,
  ) {}

  async login(email: string, password: string): Promise<TokenPair> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, role: true, passwordHash: true },
    });

    if (!user) {
      this.dummyHash ??= this.passwordHasher.hash(
        randomBytes(32).toString('hex'),
      );
      await this.passwordHasher.verify(await this.dummyHash, password);
      logEvent(this.logger, 'auth.login.failed', { reason: 'unknown_account' });
      throw new UnauthorizedException('Credenciais inválidas');
    }

    if (!(await this.passwordHasher.verify(user.passwordHash, password))) {
      logEvent(this.logger, 'auth.login.failed', {
        reason: 'wrong_password',
        userId: user.id,
      });
      throw new UnauthorizedException('Credenciais inválidas');
    }

    const refreshToken = await this.createRefreshToken(this.prisma, user.id);
    const accessToken = await this.signAccessToken(user);
    logEvent(this.logger, 'auth.login.succeeded', {
      userId: user.id,
      role: user.role,
    });
    return { accessToken, refreshToken };
  }

  async refresh(token: string): Promise<TokenPair> {
    const tokenHash = hashRefreshToken(token);

    // Nunca lança dentro da transação: a revogação em massa por reutilização
    // precisa ser comitada mesmo quando a resposta é 401.
    const result = await this.prisma.$transaction(
      async (tx): Promise<RotationResult> => {
        const now = new Date();
        const current = await tx.refreshToken.findUnique({
          where: { tokenHash },
        });
        if (!current) {
          return { ok: false, reason: 'unknown' };
        }

        const { userId } = current;
        if (current.revokedAt) {
          const revokedCount = await this.revokeAllActive(tx, userId, now);
          return { ok: false, reason: 'reused', userId, revokedCount };
        }

        if (current.expiresAt <= now) {
          return { ok: false, reason: 'expired', userId };
        }

        // Compare-and-set: sob concorrência, só uma transação revoga a linha;
        // a outra espera o lock, obtém count 0 e é tratada como reutilização.
        const claim = await tx.refreshToken.updateMany({
          where: { id: current.id, revokedAt: null },
          data: { revokedAt: now },
        });
        if (claim.count === 0) {
          const revokedCount = await this.revokeAllActive(tx, userId, now);
          return { ok: false, reason: 'reused', userId, revokedCount };
        }

        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { id: true, email: true, role: true },
        });
        const refreshToken = await this.createRefreshToken(tx, user.id);
        return { ok: true, user, refreshToken };
      },
    );

    if (!result.ok) {
      this.logRefreshFailure(result);
      throw new UnauthorizedException();
    }

    const accessToken = await this.signAccessToken(result.user);
    logEvent(this.logger, 'auth.refresh.succeeded', { userId: result.user.id });
    return { accessToken, refreshToken: result.refreshToken };
  }

  // Só revoga token do próprio usuário; o resultado não é exposto.
  async logout(userId: string, token: string): Promise<void> {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { tokenHash: hashRefreshToken(token), userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count > 0) {
      logEvent(this.logger, 'auth.logout', { userId });
    }
  }

  // Também ocorre sem ataque: duas abas, ou token já revogado por logout ou
  // troca de papel. revokedCount diz se ainda havia sessão ativa.
  private logRefreshFailure(result: RotationResult & { ok: false }): void {
    switch (result.reason) {
      case 'reused':
        return logEvent(this.logger, 'auth.refresh.reused', {
          userId: result.userId,
          revokedCount: result.revokedCount,
        });
      case 'expired':
        return logEvent(this.logger, 'auth.refresh.rejected', {
          reason: 'expired',
          userId: result.userId,
        });
      case 'unknown':
        return logEvent(this.logger, 'auth.refresh.rejected', {
          reason: 'unknown',
        });
    }
  }

  private signAccessToken(user: TokenOwner): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };
    return this.jwtService.signAsync(payload);
  }

  private async createRefreshToken(
    db: Prisma.TransactionClient,
    userId: string,
  ): Promise<string> {
    const refreshToken = generateRefreshToken();
    await db.refreshToken.create({
      data: {
        userId,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + refreshTokenTtlMs()),
      },
    });
    return refreshToken;
  }

  private async revokeAllActive(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ): Promise<number> {
    const { count } = await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
    return count;
  }
}
