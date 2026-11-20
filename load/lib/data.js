// Geradores de dados sintéticos. Tudo que o simulador cria é identificável:
// e-mails sim-*@carga.local e títulos/nomes com o prefixo [sim].
import { sleep } from 'k6';

export const SIM_PREFIX = '[sim]';
export const ACTIVE_CATEGORIES = [
  `${SIM_PREFIX} Acesso`,
  `${SIM_PREFIX} Financeiro`,
  `${SIM_PREFIX} Técnico`,
];
export const INACTIVE_CATEGORY = `${SIM_PREFIX} Legado`;

export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const SUBJECTS = [
  'Não consigo acessar minha conta',
  'Cobrança em duplicidade na fatura',
  'Erro ao gerar o boleto',
  'Aplicativo fecha ao abrir o relatório',
  'Alteração de e-mail de cadastro',
  'Nota fiscal não chegou',
  'Lentidão no painel de pedidos',
  'Integração com o ERP parou',
];

const DETAILS = [
  'Desde ontem o problema acontece em todas as tentativas.',
  'Já tentei limpar o cache e trocar de navegador, sem sucesso.',
  'Preciso de uma solução urgente porque afeta o fechamento do mês.',
  'Segue o número do pedido para referência: 48213.',
  'O erro aparece logo depois de confirmar a operação.',
];

const CUSTOMER_REPLIES = [
  'Segue o print da tela com o erro.',
  'Testei de novo e continua igual.',
  'Obrigado, vou aguardar o retorno.',
  'Consegui reproduzir no celular também.',
];

const STAFF_REPLIES = [
  'Estamos analisando o caso.',
  'Pode confirmar se o problema persiste agora?',
  'Encaminhei para a equipe responsável.',
  'Ajuste aplicado, por favor verifique.',
];

const INTERNAL_NOTES = [
  'Cliente recorrente, priorizar.',
  'Possível relação com o incidente da semana.',
  'Verificar logs do serviço de pagamentos.',
];

export const pick = (list) => list[Math.floor(Math.random() * list.length)];
export const chance = (probability) => Math.random() < probability;
export const pause = (min, max) => sleep(min + Math.random() * (max - min));

export const customerEmail = (runId, vu) =>
  `sim-cliente-${runId}-${vu}@carga.local`;
export const supportEmail = (index) => `sim-atendente-${index}@carga.local`;

export function ticketPayload(categoryId) {
  return {
    title: `${SIM_PREFIX} ${pick(SUBJECTS)}`,
    description: `${pick(DETAILS)} ${pick(DETAILS)}`,
    priority: pick(PRIORITIES),
    categoryId,
  };
}

export const customerReply = () => pick(CUSTOMER_REPLIES);
export const staffReply = () => pick(STAFF_REPLIES);
export const internalNote = () => pick(INTERNAL_NOTES);

// UUID v4 aleatório (para o erro "ticket inexistente").
export function randomUuid() {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) {
    let digit = Math.floor(Math.random() * 16);
    if (i === 12) digit = 4;
    if (i === 16) digit = (digit & 0x3) | 0x8;
    out += hex[digit];
    if (i === 7 || i === 11 || i === 15 || i === 19) out += '-';
  }
  return out;
}
