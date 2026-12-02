import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TransactionType, TransactionStatus } from '@prisma/client';
import { addMonths } from 'date-fns';
import { prisma } from '../lib/prisma.js';

function parseMonthStart(monthStr?: string): { year: number; monthZeroIndexed: number; monthDate: Date; periodStart: Date; periodEnd: Date } {
  let year: number;
  let monthZeroIndexed: number;

  if (monthStr && /^\d{4}-\d{2}/.test(monthStr)) {
    const parts = monthStr.split('-');
    year = Number(parts[0]);
    monthZeroIndexed = Number(parts[1]) - 1;
  } else {
    const now = new Date();
    year = now.getUTCFullYear();
    monthZeroIndexed = now.getUTCMonth();
  }

  const monthDate = new Date(Date.UTC(year, monthZeroIndexed, 1, 12, 0, 0, 0));
  const periodStart = new Date(Date.UTC(year, monthZeroIndexed, 1, 0, 0, 0, 0));
  const periodEnd = new Date(Date.UTC(year, monthZeroIndexed + 1, 0, 23, 59, 59, 999));

  return { year, monthZeroIndexed, monthDate, periodStart, periodEnd };
}

export async function budgetRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.authenticate);

  // Listar orçamentos do mês com cálculo real de gastos por categoria/subcategoria
  app.get('/', async (request) => {
    const { workspaceId } = request.user;
    const query = z
      .object({
        month: z.string().optional(),
        cardDateMode: z.enum(['PURCHASE_DATE', 'COMPETENCE_DATE']).default('PURCHASE_DATE'),
      })
      .parse(request.query);

    const { year, monthZeroIndexed, periodStart, periodEnd } = parseMonthStart(query.month);

    // Buscar budgets do mês (com tolerância de hora no dia 1)
    const budgets = await prisma.budget.findMany({
      where: {
        workspaceId,
        month: {
          gte: periodStart,
          lte: new Date(Date.UTC(year, monthZeroIndexed, 1, 23, 59, 59, 999)),
        },
      },
      include: {
        category: {
          include: {
            parent: true,
            children: { select: { id: true } },
          },
        },
      },
      orderBy: { plannedAmount: 'desc' },
    });

    // Buscar todas as despesas do mês (CLEARED + RECONCILED + PENDING)
    const whereTx: any = {
      workspaceId,
      type: TransactionType.EXPENSE,
      status: { in: [TransactionStatus.CLEARED, TransactionStatus.RECONCILED, TransactionStatus.PENDING] },
      categoryId: { not: null },
    };

    if (query.cardDateMode === 'PURCHASE_DATE') {
      whereTx.date = { gte: periodStart, lte: periodEnd };
    } else {
      whereTx.OR = [
        { competenceDate: { gte: periodStart, lte: periodEnd } },
        { competenceDate: null, date: { gte: periodStart, lte: periodEnd } },
      ];
    }

    const expenses = await prisma.transaction.findMany({
      where: whereTx,
      select: {
        id: true,
        amount: true,
        status: true,
        categoryId: true,
      },
    });

    // Mapear gastos por categoryId
    const spentByCategory = new Map<string, { total: number; cleared: number; pending: number; count: number }>();
    for (const tx of expenses) {
      if (!tx.categoryId) continue;
      const amt = Math.abs(Number(tx.amount));
      const cur = spentByCategory.get(tx.categoryId) || { total: 0, cleared: 0, pending: 0, count: 0 };
      cur.total += amt;
      if (tx.status === TransactionStatus.PENDING) cur.pending += amt;
      else cur.cleared += amt;
      cur.count += 1;
      spentByCategory.set(tx.categoryId, cur);
    }

    let totalPlanned = 0;
    let totalSpent = 0;
    let totalRemainingToSpend = 0;

    const items = budgets.map((b) => {
      const planned = Number(b.plannedAmount);
      totalPlanned += planned;

      // Se a categoria orçada é pai, soma ela própria + suas subcategorias
      const targetCategoryIds = [b.categoryId, ...b.category.children.map((c) => c.id)];

      let spent = 0;
      let clearedSpent = 0;
      let pendingSpent = 0;
      let txCount = 0;

      for (const cid of targetCategoryIds) {
        const s = spentByCategory.get(cid);
        if (s) {
          spent += s.total;
          clearedSpent += s.cleared;
          pendingSpent += s.pending;
          txCount += s.count;
        }
      }

      totalSpent += spent;
      const remaining = planned - spent;
      if (remaining > 0) {
        totalRemainingToSpend += remaining;
      }

      const percentage = planned > 0 ? Number(((spent / planned) * 100).toFixed(1)) : 0;
      const threshold = b.alertThreshold ?? 80;
      const alertState =
        percentage >= 100 ? 'EXCEEDED' : percentage >= threshold ? 'WARNING' : 'OK';

      return {
        id: b.id,
        categoryId: b.categoryId,
        categoryName: b.category.name,
        parentCategoryName: b.category.parent?.name || null,
        categoryColor: b.category.color || b.category.parent?.color || '#10B981',
        month: `${year}-${String(monthZeroIndexed + 1).padStart(2, '0')}`,
        plannedAmount: Number(planned.toFixed(2)),
        spentAmount: Number(spent.toFixed(2)),
        clearedSpent: Number(clearedSpent.toFixed(2)),
        pendingSpent: Number(pendingSpent.toFixed(2)),
        remainingAmount: Number(remaining.toFixed(2)),
        percentage,
        alertThreshold: threshold,
        alertState,
        transactionCount: txCount,
      };
    });

    // Ordenar: estourados / maior % primeiro
    items.sort((a, b) => b.percentage - a.percentage || b.plannedAmount - a.plannedAmount);

    return {
      month: `${year}-${String(monthZeroIndexed + 1).padStart(2, '0')}`,
      cardDateMode: query.cardDateMode,
      summary: {
        totalPlanned: Number(totalPlanned.toFixed(2)),
        totalSpent: Number(totalSpent.toFixed(2)),
        totalRemainingToSpend: Number(totalRemainingToSpend.toFixed(2)),
        overallPercentage: totalPlanned > 0 ? Number(((totalSpent / totalPlanned) * 100).toFixed(1)) : 0,
        budgetCount: items.length,
      },
      budgets: items,
    };
  });

  // Criar ou atualizar orçamento (com opção de replicar para N meses futuros)
  app.post('/', async (request, reply) => {
    const { workspaceId } = request.user;

    const schema = z.object({
      categoryId: z.string().uuid(),
      month: z.string(), // YYYY-MM
      plannedAmount: z.number().positive(),
      alertThreshold: z.number().int().min(10).max(100).default(80),
      replicateMonths: z.number().int().min(1).max(24).default(1),
    });

    const data = schema.parse(request.body);

    const category = await prisma.category.findFirst({
      where: { id: data.categoryId, workspaceId },
    });

    if (!category) {
      return reply.status(404).send({ error: 'Categoria não encontrada' });
    }

    const { monthDate } = parseMonthStart(data.month);
    const createdOrUpdated = [];

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < data.replicateMonths; i++) {
        const targetMonth = addMonths(monthDate, i);
        const normalizedMonth = new Date(
          Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth(), 1, 12, 0, 0, 0)
        );

        const existing = await tx.budget.findFirst({
          where: {
            workspaceId,
            categoryId: data.categoryId,
            month: {
              gte: new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth(), 1, 0, 0, 0, 0)),
              lte: new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth(), 1, 23, 59, 59, 999)),
            },
          },
        });

        if (existing) {
          const updated = await tx.budget.update({
            where: { id: existing.id },
            data: {
              plannedAmount: data.plannedAmount,
              alertThreshold: data.alertThreshold,
            },
          });
          createdOrUpdated.push(updated);
        } else {
          const created = await tx.budget.create({
            data: {
              workspaceId,
              categoryId: data.categoryId,
              month: normalizedMonth,
              plannedAmount: data.plannedAmount,
              alertThreshold: data.alertThreshold,
            },
          });
          createdOrUpdated.push(created);
        }
      }
    });

    return reply.status(201).send({
      message: 'Orçamento salvo com sucesso',
      count: createdOrUpdated.length,
    });
  });

  // Copiar orçamentos do mês anterior para o mês selecionado
  app.post('/copy-previous', async (request, reply) => {
    const { workspaceId } = request.user;
    const { month } = z.object({ month: z.string() }).parse(request.body);

    const { year, monthZeroIndexed, monthDate } = parseMonthStart(month);
    const prevDate = addMonths(monthDate, -1);
    const prevStart = new Date(Date.UTC(prevDate.getUTCFullYear(), prevDate.getUTCMonth(), 1, 0, 0, 0, 0));
    const prevEnd = new Date(Date.UTC(prevDate.getUTCFullYear(), prevDate.getUTCMonth(), 1, 23, 59, 59, 999));

    const prevBudgets = await prisma.budget.findMany({
      where: {
        workspaceId,
        month: { gte: prevStart, lte: prevEnd },
      },
    });

    if (prevBudgets.length === 0) {
      return reply.status(400).send({ error: 'Não há orçamentos cadastrados no mês anterior para copiar.' });
    }

    const curStart = new Date(Date.UTC(year, monthZeroIndexed, 1, 0, 0, 0, 0));
    const curEnd = new Date(Date.UTC(year, monthZeroIndexed, 1, 23, 59, 59, 999));

    let copied = 0;
    await prisma.$transaction(async (tx) => {
      for (const pb of prevBudgets) {
        const exists = await tx.budget.findFirst({
          where: {
            workspaceId,
            categoryId: pb.categoryId,
            month: { gte: curStart, lte: curEnd },
          },
        });

        if (!exists) {
          await tx.budget.create({
            data: {
              workspaceId,
              categoryId: pb.categoryId,
              month: monthDate,
              plannedAmount: pb.plannedAmount,
              alertThreshold: pb.alertThreshold,
              rollover: pb.rollover,
            },
          });
          copied++;
        }
      }
    });

    return reply.send({
      message: `${copied} orçamento(s) copiado(s) do mês anterior.`,
      copied,
    });
  });

  // Excluir orçamento (opcionalmente dos meses seguintes da mesma categoria)
  app.delete('/:id', async (request, reply) => {
    const { workspaceId } = request.user;
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { applyToFuture } = z.object({ applyToFuture: z.enum(['true', 'false']).optional() }).parse(request.query);

    const budget = await prisma.budget.findFirst({
      where: { id, workspaceId },
    });

    if (!budget) {
      return reply.status(404).send({ error: 'Orçamento não encontrado' });
    }

    if (applyToFuture === 'true') {
      await prisma.budget.deleteMany({
        where: {
          workspaceId,
          categoryId: budget.categoryId,
          month: { gte: budget.month },
        },
      });
    } else {
      await prisma.budget.delete({ where: { id } });
    }

    return reply.send({ message: 'Orçamento removido com sucesso' });
  });
}
