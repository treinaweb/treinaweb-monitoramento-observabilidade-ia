import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { Paginated } from '../common/dto/paginated.js';
import { Prisma, Role, TicketStatus } from '../generated/prisma/client.js';
import { EventFields, logEvent } from '../logging/events.js';
import {
  observeClose,
  observeFirstAssignment,
} from '../metrics/domain-metrics.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssignTicketDto } from './dto/assign-ticket.dto.js';
import { CreateTicketDto } from './dto/create-ticket.dto.js';
import { ListTicketsQueryDto } from './dto/list-tickets-query.dto.js';
import { UpdateStatusDto } from './dto/update-status.dto.js';
import { ticketSelect, TicketView } from './ticket-select.js';
import { canTransition } from './ticket-transitions.js';
import { visibilityWhere } from './ticket-visibility.js';

const ASSIGNABLE_STATUSES: TicketStatus[] = [
  TicketStatus.OPEN,
  TicketStatus.IN_PROGRESS,
  TicketStatus.WAITING_CUSTOMER,
];

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(
    dto: CreateTicketDto,
    user: AuthenticatedUser,
  ): Promise<TicketView> {
    // Inexistente e inativa com a mesma resposta.
    const category = await this.prisma.category.findFirst({
      where: { id: dto.categoryId, active: true },
      select: { id: true },
    });
    if (!category) {
      throw new UnprocessableEntityException(
        'Categoria inexistente ou inativa',
      );
    }

    const ticket = await this.prisma.ticket.create({
      data: { ...dto, customerId: user.id },
      select: ticketSelect,
    });
    logEvent(this.logger, 'ticket.created', {
      ticketId: ticket.id,
      categoryId: category.id,
      priority: ticket.priority,
    });
    return ticket;
  }

  async findAll(
    query: ListTicketsQueryDto,
    user: AuthenticatedUser,
  ): Promise<Paginated<TicketView>> {
    const { page, limit, status, priority } = query;
    // AND explícito: um filtro nunca sobrescreve a regra de visibilidade.
    const where: Prisma.TicketWhereInput = {
      AND: [visibilityWhere(user), { status, priority }],
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.ticket.findMany({
        where,
        select: ticketSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.ticket.count({ where }),
    ]);

    return { data, page, limit, total };
  }

  // Inexistente e invisível respondem igual (404, nunca 403). Toda rota com
  // :id passa por aqui antes de qualquer regra ou escrita.
  async findVisibleOrFail(
    id: string,
    user: AuthenticatedUser,
  ): Promise<TicketView> {
    const ticket = await this.prisma.ticket.findFirst({
      where: { AND: [{ id }, visibilityWhere(user)] },
      select: ticketSelect,
    });
    if (!ticket) {
      throw new NotFoundException('Ticket não encontrado');
    }
    return ticket;
  }

  async assign(
    id: string,
    dto: AssignTicketDto,
    user: AuthenticatedUser,
  ): Promise<TicketView> {
    if (user.role === Role.SUPPORT && dto.assigneeId !== undefined) {
      throw new BadRequestException(
        'assigneeId não é permitido: o atendente assume o ticket para si',
      );
    }
    if (user.role === Role.ADMIN && dto.assigneeId === undefined) {
      throw new BadRequestException('assigneeId é obrigatório');
    }

    const ticket = await this.findVisibleOrFail(id, user);

    if (user.role === Role.SUPPORT) {
      // Visível para o SUPPORT = da fila ou já dele.
      if (ticket.assignee?.id === user.id) {
        throw new UnprocessableEntityException(
          'O ticket já está atribuído a você',
        );
      }
      const updated = await this.writeIfUnchanged(
        'assign',
        { id, status: TicketStatus.OPEN, assigneeId: null },
        { assigneeId: user.id, status: TicketStatus.IN_PROGRESS },
      );
      this.recordAssigned(ticket, user.id);
      return updated;
    }

    if (!ASSIGNABLE_STATUSES.includes(ticket.status)) {
      throw new UnprocessableEntityException(
        'O status do ticket não permite atribuição',
      );
    }
    const assignee = await this.prisma.user.findFirst({
      where: { id: dto.assigneeId, role: Role.SUPPORT },
      select: { id: true },
    });
    if (!assignee) {
      throw new UnprocessableEntityException(
        'O destinatário deve ser um atendente (SUPPORT)',
      );
    }

    const updated = await this.writeIfUnchanged(
      'assign',
      { id, status: ticket.status, assigneeId: ticket.assignee?.id ?? null },
      {
        assigneeId: assignee.id,
        status:
          ticket.status === TicketStatus.OPEN
            ? TicketStatus.IN_PROGRESS
            : ticket.status,
      },
    );
    this.recordAssigned(ticket, assignee.id);
    return updated;
  }

  async changeStatus(
    id: string,
    dto: UpdateStatusDto,
    user: AuthenticatedUser,
  ): Promise<TicketView> {
    const ticket = await this.findVisibleOrFail(id, user);

    const allowed = canTransition({
      from: ticket.status,
      to: dto.status,
      role: user.role,
      isOwner: ticket.customer.id === user.id,
      isAssignee: ticket.assignee?.id === user.id,
    });
    if (!allowed) {
      throw new UnprocessableEntityException(
        `Transição de ${ticket.status} para ${dto.status} não permitida`,
      );
    }

    // assigneeId na condição: um atendente substituído entre a leitura e a
    // escrita não altera o status com a permissão antiga.
    const updated = await this.writeIfUnchanged(
      'status',
      { id, status: ticket.status, assigneeId: ticket.assignee?.id ?? null },
      dto.status === TicketStatus.CLOSED
        ? { status: dto.status, closedAt: new Date() }
        : { status: dto.status },
    );
    logEvent(this.logger, 'ticket.status_changed', {
      ticketId: id,
      from: ticket.status,
      to: dto.status,
      trigger: 'manual',
    });
    if (dto.status === TicketStatus.CLOSED) {
      observeClose(ticket);
    }
    return updated;
  }

  // Atribuir um ticket OPEN também o leva a IN_PROGRESS: os dois fatos são
  // registrados, para as transições contadas pelos logs ficarem completas.
  private recordAssigned(before: TicketView, assigneeId: string): void {
    logEvent(this.logger, 'ticket.assigned', {
      ticketId: before.id,
      from: before.assignee?.id ?? null,
      to: assigneeId,
    });
    if (before.status === TicketStatus.OPEN) {
      logEvent(this.logger, 'ticket.status_changed', {
        ticketId: before.id,
        from: TicketStatus.OPEN,
        to: TicketStatus.IN_PROGRESS,
        trigger: 'assignment',
      });
      observeFirstAssignment(before);
    }
  }

  // Compare-and-set: grava só se o ticket ainda está no estado lido.
  private async writeIfUnchanged(
    operation: EventFields['ticket.write_conflict']['operation'],
    where: Prisma.TicketWhereInput & { id: string },
    data: Prisma.TicketUncheckedUpdateManyInput,
  ): Promise<TicketView> {
    const { count } = await this.prisma.ticket.updateMany({ where, data });
    if (count === 0) {
      logEvent(this.logger, 'ticket.write_conflict', {
        ticketId: where.id,
        operation,
      });
      throw new ConflictException('O ticket foi alterado por outra requisição');
    }
    return this.prisma.ticket.findUniqueOrThrow({
      where: { id: where.id },
      select: ticketSelect,
    });
  }
}
