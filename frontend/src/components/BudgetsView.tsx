"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  Target,
  Plus,
  ArrowLeft,
  Trash2,
  Edit3,
  Copy,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  Check,
} from "lucide-react";
import { formatCurrency, parseCurrencyInput } from "@/lib/utils";
import { API_BASE } from "@/lib/api";
import { CategoryCombobox } from "./CategoryCombobox";

interface BudgetItem {
  id: string;
  categoryId: string;
  categoryName: string;
  parentCategoryName: string | null;
  categoryColor: string;
  month: string;
  plannedAmount: number;
  spentAmount: number;
  clearedSpent: number;
  pendingSpent: number;
  remainingAmount: number;
  percentage: number;
  alertThreshold: number;
  alertState: "OK" | "WARNING" | "EXCEEDED";
  transactionCount: number;
}

interface BudgetsResponse {
  month: string;
  cardDateMode: "PURCHASE_DATE" | "COMPETENCE_DATE";
  summary: {
    totalPlanned: number;
    totalSpent: number;
    totalRemainingToSpend: number;
    overallPercentage: number;
    budgetCount: number;
  };
  budgets: BudgetItem[];
}

interface BudgetsViewProps {
  currentDate: Date;
  categories: Array<{ id: string; name: string; type: string; children?: Array<{ id: string; name: string }> }>;
  onBack: () => void;
}

export function BudgetsView({ currentDate, categories, onBack }: BudgetsViewProps) {
  const [data, setData] = useState<BudgetsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [cardDateMode, setCardDateMode] = useState<"PURCHASE_DATE" | "COMPETENCE_DATE">("PURCHASE_DATE");

  // Estado do formulário de criação/edição rápida
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [alertThreshold, setAlertThreshold] = useState(80);
  const [replicateMonths, setReplicateMonths] = useState(12);
  const [saving, setSaving] = useState(false);
  const [copyingPrev, setCopyingPrev] = useState(false);

  const monthParam = useMemo(() => {
    const y = currentDate.getFullYear();
    const m = String(currentDate.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  }, [currentDate]);

  const monthLabel = useMemo(() => {
    const name = currentDate.toLocaleDateString("pt-BR", { month: "long" });
    return `${name.charAt(0).toUpperCase() + name.slice(1)} de ${currentDate.getFullYear()}`;
  }, [currentDate]);

  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === "EXPENSE"),
    [categories]
  );

  async function fetchBudgets() {
    const token = localStorage.getItem("token");
    if (!token) return;

    setLoading(true);
    try {
      const params = new URLSearchParams({
        month: monthParam,
        cardDateMode,
      });

      const res = await fetch(`${API_BASE}/budgets?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.ok) {
        const json: BudgetsResponse = await res.json();
        setData(json);
      }
    } catch (err) {
      console.error("Erro ao carregar orçamentos:", err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchBudgets();
  }, [monthParam, cardDateMode]);

  function openNewForm() {
    setEditingCategoryId("");
    setAmountInput("");
    setAlertThreshold(80);
    setReplicateMonths(12);
    setIsFormOpen(true);
  }

  function openEditForm(item: BudgetItem) {
    setEditingCategoryId(item.categoryId);
    setAmountInput(item.plannedAmount.toFixed(2).replace(".", ","));
    setAlertThreshold(item.alertThreshold);
    setReplicateMonths(1);
    setIsFormOpen(true);
  }

  async function handleSaveBudget(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCategoryId) {
      alert("Selecione uma categoria ou subcategoria.");
      return;
    }

    const parsedAmount = parseCurrencyInput(amountInput);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      alert("Informe um valor de limite válido.");
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) return;

    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/budgets`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          categoryId: editingCategoryId,
          month: monthParam,
          plannedAmount: parsedAmount,
          alertThreshold: Number(alertThreshold),
          replicateMonths: Number(replicateMonths),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Erro ao salvar orçamento");
      }

      setIsFormOpen(false);
      await fetchBudgets();
    } catch (err: any) {
      alert(err.message || "Falha ao salvar orçamento");
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyPrevious() {
    const token = localStorage.getItem("token");
    if (!token) return;

    setCopyingPrev(true);
    try {
      const res = await fetch(`${API_BASE}/budgets/copy-previous`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ month: monthParam }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Não foi possível copiar o orçamento do mês anterior.");
      }

      await fetchBudgets();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setCopyingPrev(false);
    }
  }

  async function handleDeleteBudget(item: BudgetItem) {
    const applyFuture = confirm(
      `Remover o orçamento de "${item.categoryName}"?\n\nClique em OK para remover também dos meses seguintes (ou Cancelar para desistir).`
    );
    if (!applyFuture) return;

    const token = localStorage.getItem("token");
    if (!token) return;

    try {
      const res = await fetch(`${API_BASE}/budgets/${item.id}?applyToFuture=true`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.ok) {
        await fetchBudgets();
      }
    } catch (err) {
      console.error("Erro ao excluir orçamento:", err);
    }
  }

  const summary = data?.summary || {
    totalPlanned: 0,
    totalSpent: 0,
    totalRemainingToSpend: 0,
    overallPercentage: 0,
    budgetCount: 0,
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Cabeçalho */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-semibold"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Visão Geral</span>
          </button>

          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/20">
              <Target className="h-5 w-5 text-amber-400" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-100 tracking-tight">Orçamentos Mensais</h1>
              <p className="text-xs text-slate-400">
                Controle de metas e tetos de gastos para <strong className="text-slate-200">{monthLabel}</strong>
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyPrevious}
            disabled={copyingPrev}
            className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5 text-slate-400" />
            <span>{copyingPrev ? "Copiando..." : "Copiar Mês Anterior"}</span>
          </button>

          <button
            type="button"
            onClick={openNewForm}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-md shadow-amber-500/20 transition-all hover:scale-[1.02] active:scale-[0.98] flex items-center gap-1.5"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
            <span>Novo Orçamento</span>
          </button>
        </div>
      </div>

      {/* Resumo Consolidado dos Orçamentos */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 border border-slate-800/80 space-y-1.5">
          <span className="text-xs font-medium text-slate-400">Total Orçado ({summary.budgetCount} metas)</span>
          <p className="text-2xl font-black text-slate-100">{formatCurrency(summary.totalPlanned)}</p>
          <p className="text-[11px] text-slate-500">Limite total planejado nas categorias monitoradas</p>
        </div>

        <div className="p-5 rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 border border-slate-800/80 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Já Gasto no Mês</span>
            <span
              className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                summary.overallPercentage >= 100
                  ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                  : summary.overallPercentage >= 80
                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                  : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
              }`}
            >
              {summary.overallPercentage.toFixed(1).replace(".", ",")}%
            </span>
          </div>
          <p className="text-2xl font-black text-rose-400">{formatCurrency(summary.totalSpent)}</p>
          <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden mt-1">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                summary.overallPercentage >= 100
                  ? "bg-rose-500"
                  : summary.overallPercentage >= 80
                  ? "bg-amber-400"
                  : "bg-emerald-500"
              }`}
              style={{ width: `${Math.min(100, summary.overallPercentage)}%` }}
            />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 border border-slate-800/80 space-y-1.5">
          <span className="text-xs font-medium text-slate-400">Disponível para Gastar</span>
          <p className="text-2xl font-black text-emerald-400">{formatCurrency(summary.totalRemainingToSpend)}</p>
          <p className="text-[11px] text-slate-500">Saldo restante dentro dos tetos planejados</p>
        </div>
      </div>

      {/* Critério do Cartão */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-slate-900/60 border border-slate-800/80 text-xs">
        <span className="text-slate-400">
          Dica: Use orçamentos para gastos variáveis como <strong className="text-slate-200">Supermercado, Combustível e Farmácia</strong>, mantendo o extrato do cartão limpo.
        </span>

        <div className="flex items-center gap-1.5 text-slate-400">
          <Info className="h-3.5 w-3.5" />
          <span>Compras de cartão pela</span>
          <select
            value={cardDateMode}
            onChange={(e) => setCardDateMode(e.target.value as "PURCHASE_DATE" | "COMPETENCE_DATE")}
            className="bg-transparent font-semibold text-slate-200 underline decoration-dotted underline-offset-4 focus:outline-none cursor-pointer"
          >
            <option value="PURCHASE_DATE" className="bg-slate-900">
              data da compra
            </option>
            <option value="COMPETENCE_DATE" className="bg-slate-900">
              competência da fatura
            </option>
          </select>
        </div>
      </div>

      {/* Formulário Inline de Novo / Editar Orçamento */}
      {isFormOpen && (
        <form
          onSubmit={handleSaveBudget}
          className="p-5 rounded-2xl bg-slate-900/90 border border-amber-500/30 shadow-xl space-y-4 animate-in fade-in slide-in-from-top-2 duration-150"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Target className="h-4 w-4 text-amber-400" />
              <span>Definir Teto de Orçamento</span>
            </h3>
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-400">Categoria / Subcategoria</label>
              <CategoryCombobox
                categories={expenseCategories}
                selectedId={editingCategoryId}
                onSelect={(id) => setEditingCategoryId(id)}
                placeholder="Selecione a categoria..."
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-400">Limite Mensal (R$)</label>
              <input
                type="text"
                required
                placeholder="Ex: 2000,00"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm font-bold text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-400">Alertar ao atingir (%)</label>
              <select
                value={alertThreshold}
                onChange={(e) => setAlertThreshold(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value={70}>70% do limite</option>
                <option value={80}>80% do limite (padrão)</option>
                <option value={90}>90% do limite</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-400">Aplicar por quantos meses?</label>
              <select
                value={replicateMonths}
                onChange={(e) => setReplicateMonths(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value={1}>Apenas {monthLabel}</option>
                <option value={3}>Próximos 3 meses</option>
                <option value={6}>Próximos 6 meses</option>
                <option value={12}>Próximos 12 meses (1 ano)</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{saving ? "Salvando..." : "Salvar Orçamento"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Lista de Termômetros por Categoria */}
      {loading ? (
        <div className="py-16 text-center text-sm text-slate-400 animate-pulse">
          Calculando orçamentos de {monthLabel}...
        </div>
      ) : !data || data.budgets.length === 0 ? (
        <div className="p-12 rounded-2xl bg-slate-900/40 border border-slate-800/80 text-center space-y-3">
          <Target className="h-10 w-10 text-slate-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-300">
            Nenhum orçamento definido para {monthLabel}.
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Defina tetos mensais para categorias variáveis como Supermercado, Combustível e Farmácia para acompanhar seus gastos em tempo real.
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={openNewForm}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5"
            >
              <Plus className="h-4 w-4" />
              <span>Criar Primeiro Orçamento</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.budgets.map((item) => {
            const isExceeded = item.alertState === "EXCEEDED";
            const isWarning = item.alertState === "WARNING";

            return (
              <div
                key={item.id}
                className={`p-5 rounded-2xl border bg-slate-900/50 space-y-3 transition-all ${
                  isExceeded
                    ? "border-rose-500/40 bg-rose-500/[0.03]"
                    : isWarning
                    ? "border-amber-500/40 bg-amber-500/[0.03]"
                    : "border-slate-800/80"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-3 h-3 rounded-full flex-shrink-0"
                        style={{ backgroundColor: item.categoryColor }}
                      />
                      <h3 className="font-bold text-sm text-slate-100 truncate">
                        {item.parentCategoryName ? (
                          <>
                            <span className="text-slate-400 font-medium">{item.parentCategoryName} › </span>
                            {item.categoryName}
                          </>
                        ) : (
                          item.categoryName
                        )}
                      </h3>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {item.transactionCount} {item.transactionCount === 1 ? "lançamento" : "lançamentos"} no mês
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditForm(item)}
                      title="Editar limite"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteBudget(item)}
                      title="Remover orçamento"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Valores: Gasto vs Orçado */}
                <div className="flex items-baseline justify-between">
                  <div>
                    <span className="text-base font-black text-slate-100">
                      {formatCurrency(item.spentAmount)}
                    </span>
                    <span className="text-xs text-slate-400 ml-1.5">
                      de {formatCurrency(item.plannedAmount)}
                    </span>
                  </div>

                  <span
                    className={`text-xs font-bold flex items-center gap-1 ${
                      isExceeded
                        ? "text-rose-400"
                        : isWarning
                        ? "text-amber-400"
                        : "text-emerald-400"
                    }`}
                  >
                    {isExceeded ? (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    ) : isWarning ? (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    {item.percentage.toFixed(1).replace(".", ",")}%
                  </span>
                </div>

                {/* Termômetro */}
                <div className="w-full h-2.5 bg-slate-950 rounded-full overflow-hidden border border-slate-800/80">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isExceeded ? "bg-rose-500" : isWarning ? "bg-amber-400" : "bg-emerald-500"
                    }`}
                    style={{ width: `${Math.min(100, item.percentage)}%` }}
                  />
                </div>

                {/* Rodapé: Restante ou Excedido */}
                <div className="flex items-center justify-between text-[11px]">
                  {item.remainingAmount >= 0 ? (
                    <span className="text-slate-400">
                      Restam <strong className="text-emerald-400">{formatCurrency(item.remainingAmount)}</strong> disponíveis
                    </span>
                  ) : (
                    <span className="text-rose-400 font-medium">
                      Excedeu em <strong>{formatCurrency(Math.abs(item.remainingAmount))}</strong>
                    </span>
                  )}
                  <span className="text-slate-500">Alerta: {item.alertThreshold}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
