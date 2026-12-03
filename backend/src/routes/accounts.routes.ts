import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AccountType, InvestmentType, TransactionStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export async function accountRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate);

  // Listar todas as contas do workspace atual
  app.get('/', async (request) => {
    const { workspaceId } = request.user;
    const { month } = z
      .object({
        month: z.string().optional(),
      })
      .parse(request.query);

    const accounts = await prisma.account.findMany({
      where: {
        workspaceId,
        isArchived: false,
      },
      orderBy: [{ type: 'asc' }, { displayOrder: 'asc' }, { name: 'asc' }],
    });

    // Se ?month=YYYY-MM for informado, calcula o saldo de fechamento acumulado até o fim do mês
    const clearedMap = new Map<string, number>();
    const projectedMap = new Map<string, number>();

    if (month && /^\d{4}-\d{2}/.test(month)) {
      const [yStr, mStr] = month.split('-');
      const year = Number(yStr);
      const mZero = Number(mStr) - 1;
      const monthEnd = new Date(Date.UTC(year, mZero + 1, 0, 23, 59, 59, 999));

      const [clearedSums, allSums] = await Promise.all([
        prisma.transaction.groupBy({
          by: ['accountId'],
          where: {
            workspaceId,
            status: { in: [TransactionStatus.CLEARED, TransactionStatus.RECONCILED] },
            date: { lte: monthEnd },
          },
          _sum: { amount: true },
        }),
        prisma.transaction.groupBy({
          by: ['accountId'],
          where: {
            workspaceId,
            date: { lte: monthEnd },
          },
          _sum: { amount: true },
        }),
      ]);

      for (const row of clearedSums) {
        clearedMap.set(row.accountId, Number(row._sum.amount || 0));
      }
      for (const row of allSums) {
        projectedMap.set(row.accountId, Number(row._sum.amount || 0));
      }
    }

    const enrichedAccounts = accounts.map((acc) => {
      const initBal = Number(acc.initialBalance);
      const monthClosingClearedBalance = month
        ? Number((initBal + (clearedMap.get(acc.id) ?? 0)).toFixed(2))
        : Number(acc.currentBalance);
      const monthClosingProjectedBalance = month
        ? Number((initBal + (projectedMap.get(acc.id) ?? 0)).toFixed(2))
        : Number(acc.projectedBalance);

      return {
        ...acc,
        monthClosingClearedBalance,
        monthClosingProjectedBalance,
      };
    });

    // Totais de patrimônio e saldo
    const totalChecking = accounts
      .filter((a) => a.type === AccountType.CHECKING || a.type === AccountType.SAVINGS || a.type === AccountType.CASH || a.type === AccountType.DIGITAL_WALLET)
      .reduce((acc, curr) => acc + Number(curr.currentBalance), 0);

    const totalInvestments = accounts
      .filter((a) => a.type === AccountType.INVESTMENT)
      .reduce((acc, curr) => acc + Number(curr.currentBalance), 0);

    const totalCreditCardDebt = accounts
      .filter((a) => a.type === AccountType.CREDIT_CARD)
      .reduce((acc, curr) => acc + Math.abs(Math.min(0, Number(curr.currentBalance))), 0);

    const netWorth = totalChecking + totalInvestments - totalCreditCardDebt;

    return {
      accounts: enrichedAccounts,
      summary: {
        totalChecking,
        totalInvestments,
        totalCreditCardDebt,
        netWorth,
      },
    };
  });

  // Obter detalhes de uma conta específica
  app.get('/:id', async (request, reply) => {
    const { workspaceId } = request.user;
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const account = await prisma.account.findFirst({
      where: { id, workspaceId },
      include: {
        invoices: {
          orderBy: { referenceMonth: 'desc' },
          take: 6,
        },
      },
    });

    if (!account) {
      return reply.status(404).send({ error: 'Conta não encontrada' });
    }

    return account;
  });

  // Criar nova conta
  app.post('/', async (request, reply) => {
    const { workspaceId } = request.user;

    const createAccountSchema = z.object({
      name: z.string().min(1, 'Nome é obrigatório'),
      type: z.nativeEnum(AccountType),
      currency: z.string().default('BRL'),
      initialBalance: z.number().default(0),
      institutionName: z.string().optional(),
      bankCode: z.string().optional(),
      branch: z.string().optional(),
      accountNumber: z.string().optional(),
      ofxBankId: z.string().optional(),
      ofxAccountId: z.string().optional(),
      // Cartão de crédito
      creditLimit: z.number().optional(),
      closingDay: z.number().min(1).max(31).optional(),
      dueDay: z.number().min(1).max(31).optional(),
      cardBrand: z.string().optional(),
      lastFourDigits: z.string().max(4).optional(),
      paymentAccountId: z.string().uuid().optional(),
      // Investimento
      investmentType: z.nativeEnum(InvestmentType).optional(),
      color: z.string().optional(),
      icon: z.string().optional(),
    });

    const data = createAccountSchema.parse(request.body);

    const account = await prisma.account.create({
      data: {
        workspaceId,
        ...data,
      },
    });

    return reply.status(201).send(account);
  });

  // Atualizar conta
  app.put('/:id', async (request, reply) => {
    const { workspaceId } = request.user;
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const updateAccountSchema = z.object({
      name: z.string().min(1).optional(),
      initialBalance: z.number().optional(),
      institutionName: z.string().optional(),
      bankCode: z.string().optional(),
      branch: z.string().optional(),
      accountNumber: z.string().optional(),
      creditLimit: z.number().optional(),
      closingDay: z.number().min(1).max(31).optional(),
      dueDay: z.number().min(1).max(31).optional(),
      paymentAccountId: z.string().uuid().nullable().optional(),
      color: z.string().optional(),
      icon: z.string().optional(),
      isArchived: z.boolean().optional(),
    });

    const data = updateAccountSchema.parse(request.body);

    const account = await prisma.account.updateMany({
      where: { id, workspaceId },
      data,
    });

    if (account.count === 0) {
      return reply.status(404).send({ error: 'Conta não encontrada' });
    }

    const updated = await prisma.account.findUnique({ where: { id } });
    return updated;
  });
}
