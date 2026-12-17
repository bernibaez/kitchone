import { useEffect, useState, useCallback, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import { useConfig } from '../contexts/ConfigContext';
import { useToast } from '../components/ui/Toast';
import {
  Button,
  IconButton,
  EmptyState,
  Drawer,
  SearchInput,
  Switch,
  Skeleton,
} from '../components/ui';
import {
  TAX_CLASSIFICATION_LABELS,
  type TaxClassification,
} from '../lib/ecf/types';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Pencil,
  Plus,
  Star,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';

interface Category {
  id: string;
  name: string;
}

interface Dish {
  id: string;
  name: string;
  price: number;
  percentage: number;
  category_id: string | null;
  is_active: boolean;
  created_at: string;
  tax_classification?: TaxClassification | null;
  categories?: Category | null;
}

interface DishStats {
  totalSold: number;
  soldToday: number;
  totalRevenue: number;
}

type StatusFilter = 'all' | 'active' | 'new' | 'inactive';
type SortKey = 'name' | 'sold' | 'today' | 'margin' | 'price' | 'created_at';

function getDishInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'PL';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export default function Dishes() {
  const { formatMoney } = useConfig();
  const { toast } = useToast();

  const [dishes, setDishes] = useState<Dish[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [dishStats, setDishStats] = useState<Record<string, DishStats>>({});
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({
    key: 'sold',
    dir: 'desc',
  });

  // Drawer de Crear / Editar Platillo
  const [dishDrawerOpen, setDishDrawerOpen] = useState(false);
  const [editingDish, setEditingDish] = useState<Dish | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    price: '',
    percentage: '30',
    category_id: '',
    tax_classification: '18' as TaxClassification,
    is_active: true,
  });
  const [savingDish, setSavingDish] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [dishesRes, categoriesRes, salesRes] = await Promise.all([
        supabase
          .from('dishes')
          .select('*, categories(id, name)')
          .order('name'),
        supabase.from('categories').select('*').eq('is_active', true).order('name'),
        supabase
          .from('sale_items')
          .select('dish_id, quantity, subtotal, sales(created_at)'),
      ]);

      if (dishesRes.error) throw dishesRes.error;
      const rawDishes: Dish[] = (dishesRes.data || []).map((d: any) => ({
        ...d,
        categories: Array.isArray(d.categories) ? d.categories[0] : d.categories,
      }));
      setDishes(rawDishes);

      if (categoriesRes.data) setCategories(categoriesRes.data);

      const statsMap: Record<string, DishStats> = {};
      const todayStr = new Date().toISOString().split('T')[0];

      if (!salesRes.error && salesRes.data) {
        salesRes.data.forEach((si: any) => {
          if (!si.dish_id) return;
          if (!statsMap[si.dish_id]) {
            statsMap[si.dish_id] = { totalSold: 0, soldToday: 0, totalRevenue: 0 };
          }
          const qty = Number(si.quantity) || 0;
          const sub = Number(si.subtotal) || 0;
          statsMap[si.dish_id].totalSold += qty;
          statsMap[si.dish_id].totalRevenue += sub;

          const saleObj = Array.isArray(si.sales) ? si.sales[0] : si.sales;
          const createdAt = saleObj?.created_at;
          if (createdAt && new Date(createdAt).toISOString().split('T')[0] === todayStr) {
            statsMap[si.dish_id].soldToday += qty;
          }
        });
      }

      setDishStats(statsMap);
    } catch (err: any) {
      console.error('Error loading dishes:', err);
      toast({ title: 'Error al cargar platillos', message: err.message, tone: 'bad' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleToggleAvailable = async (dish: Dish, isAvailable: boolean) => {
    try {
      const { error } = await supabase
        .from('dishes')
        .update({ is_active: isAvailable })
        .eq('id', dish.id);

      if (error) throw error;

      setDishes((prev) =>
        prev.map((d) => (d.id === dish.id ? { ...d, is_active: isAvailable } : d))
      );

      toast({
        title: isAvailable ? 'Platillo activado' : 'Platillo marcado como agotado',
        tone: isAvailable ? 'ok' : 'neutral',
      });
    } catch (err: any) {
      toast({ title: 'Error al cambiar estado', message: err.message, tone: 'bad' });
    }
  };

  const handleOpenDrawer = (dish?: Dish) => {
    if (dish) {
      setEditingDish(dish);
      setFormData({
        name: dish.name,
        price: String(dish.price),
        percentage: String(dish.percentage ?? 30),
        category_id: dish.category_id || '',
        tax_classification: (dish.tax_classification || '18') as TaxClassification,
        is_active: dish.is_active,
      });
    } else {
      setEditingDish(null);
      setFormData({
        name: '',
        price: '',
        percentage: '30',
        category_id: categories[0]?.id || '',
        tax_classification: '18',
        is_active: true,
      });
    }
    setDishDrawerOpen(true);
  };

  const handleSaveDish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDish(true);
    try {
      const basePayload = {
        name: formData.name.trim(),
        price: parseFloat(formData.price) || 0,
        percentage: parseFloat(formData.percentage) || 0,
        category_id: formData.category_id || null,
        is_active: formData.is_active,
      };
      const fullPayload = {
        ...basePayload,
        tax_classification: formData.tax_classification,
      };

      const executeWrite = async (payload: Record<string, any>) => {
        if (editingDish) {
          return supabase.from('dishes').update(payload).eq('id', editingDish.id);
        }
        return supabase.from('dishes').insert(payload);
      };

      let { error } = await executeWrite(fullPayload);
      if (error && /tax_classification/i.test(error.message || '')) {
        const retry = await executeWrite(basePayload);
        error = retry.error;
      }

      if (error) throw error;

      toast({
        title: editingDish ? 'Platillo actualizado' : 'Platillo creado',
        tone: 'ok',
      });
      setDishDrawerOpen(false);
      loadData();
    } catch (err: any) {
      toast({ title: 'Error al guardar platillo', message: err.message, tone: 'bad' });
    } finally {
      setSavingDish(false);
    }
  };

  const handleDeleteDish = async (dish: Dish) => {
    if (!confirm(`¿Eliminar definitivamente el platillo "${dish.name}"?`)) return;
    try {
      const { error } = await supabase.from('dishes').delete().eq('id', dish.id);
      if (error) throw error;
      toast({ title: 'Platillo eliminado', tone: 'ok' });
      if (editingDish?.id === dish.id) {
        setDishDrawerOpen(false);
      }
      loadData();
    } catch (err: any) {
      toast({ title: 'No se pudo eliminar el platillo', message: err.message, tone: 'bad' });
    }
  };

  // Métricas KPI y contadores de píldoras
  const metrics = useMemo(() => {
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    let activeCount = 0;
    let inactiveCount = 0;
    let addedThisMonth = 0;
    let totalMargin = 0;
    let totalMenuRevenue = 0;

    dishes.forEach((d) => {
      if (d.is_active) activeCount += 1;
      else inactiveCount += 1;

      if (new Date(d.created_at).getTime() >= thirtyDaysAgo) {
        addedThisMonth += 1;
      }

      const costPct = Number(d.percentage ?? 30);
      totalMargin += Math.max(0, 100 - costPct);
      totalMenuRevenue += dishStats[d.id]?.totalRevenue || 0;
    });

    const avgMargin = dishes.length > 0 ? Math.round(totalMargin / dishes.length) : 0;

    return {
      total: dishes.length,
      activeCount,
      inactiveCount,
      addedThisMonth,
      avgMargin,
      totalMenuRevenue,
    };
  }, [dishes, dishStats]);

  const filteredAndSortedDishes = useMemo(() => {
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const q = search.trim().toLowerCase();

    const filtered = dishes.filter((d) => {
      if (statusFilter === 'active' && !d.is_active) return false;
      if (statusFilter === 'inactive' && d.is_active) return false;
      if (statusFilter === 'new' && new Date(d.created_at).getTime() < thirtyDaysAgo) return false;
      if (selectedCategory !== 'all' && d.category_id !== selectedCategory) return false;

      if (q) {
        const nameMatch = d.name.toLowerCase().includes(q);
        const catMatch = (d.categories?.name || '').toLowerCase().includes(q);
        return nameMatch || catMatch;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const sa = dishStats[a.id] || { totalSold: 0, soldToday: 0, totalRevenue: 0 };
      const sb = dishStats[b.id] || { totalSold: 0, soldToday: 0, totalRevenue: 0 };
      let cmp = 0;

      switch (sort.key) {
        case 'name':
          cmp = a.name.localeCompare(b.name, 'es');
          break;
        case 'sold':
          cmp = sa.totalSold - sb.totalSold || a.price - b.price;
          break;
        case 'today':
          cmp = sa.soldToday - sb.soldToday;
          break;
        case 'margin':
          cmp = (100 - (a.percentage ?? 30)) - (100 - (b.percentage ?? 30));
          break;
        case 'price':
          cmp = a.price - b.price;
          break;
        case 'created_at':
          cmp = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
          break;
      }

      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }, [dishes, dishStats, search, statusFilter, selectedCategory, sort]);

  const toggleSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'name' ? 'asc' : 'desc' }
    );
  };

  const handleExport = () => {
    try {
      const rows = filteredAndSortedDishes.map((d) => {
        const st = dishStats[d.id] || { totalSold: 0, soldToday: 0, totalRevenue: 0 };
        const costPct = d.percentage ?? 30;
        const marginPct = Math.max(0, 100 - costPct);
        const taxKey = (d.tax_classification || '18') as TaxClassification;
        return {
          Platillo: d.name,
          Categoría: d.categories?.name || 'Sin categoría',
          Precio: d.price,
          'Costo (%)': costPct,
          'Margen (%)': marginPct,
          'Clasificación Fiscal': TAX_CLASSIFICATION_LABELS[taxKey] || 'ITBIS 18%',
          Vendidos: st.totalSold,
          Hoy: st.soldToday,
          Ingresos: st.totalRevenue,
          Agregado: formatShortDate(d.created_at),
          Estado: d.is_active ? 'Activo' : 'Agotado',
        };
      });

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Platillos');
      XLSX.writeFile(wb, `platillos_${new Date().toISOString().split('T')[0]}.xlsx`);
      toast({ title: 'Catálogo exportado a Excel', tone: 'ok' });
    } catch (err: any) {
      toast({ title: 'Error al exportar', message: err.message, tone: 'bad' });
    }
  };

  const SortHeader = ({
    label,
    columnKey,
    align = 'left',
  }: {
    label: string;
    columnKey: SortKey;
    align?: 'left' | 'right';
  }) => {
    const active = sort.key === columnKey;
    const Icon = active && sort.dir === 'asc' ? ChevronUp : ChevronDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(columnKey)}
        className={`inline-flex items-center gap-1 font-medium transition-colors hover:text-fg ${
          align === 'right' ? 'flex-row-reverse' : ''
        } ${active ? 'text-fg' : 'text-muted'}`}
      >
        <span>{label}</span>
        <Icon className={`h-3.5 w-3.5 ${active ? 'opacity-100' : 'opacity-60'}`} />
      </button>
    );
  };

  const filterPills: Array<{ id: StatusFilter; label: string; count: number }> = [
    { id: 'all', label: 'Todos', count: metrics.total },
    { id: 'active', label: 'Activos', count: metrics.activeCount },
    { id: 'new', label: 'Nuevos', count: metrics.addedThisMonth },
    { id: 'inactive', label: 'Agotados', count: metrics.inactiveCount },
  ];

  const previewPrice = parseFloat(formData.price) || 0;
  const previewCostPct = parseFloat(formData.percentage) || 0;
  const previewCostAmt = previewPrice * (previewCostPct / 100);
  const previewMarginPct = Math.max(0, 100 - previewCostPct);

  return (
    <div className="space-y-6">
      {/* Encabezado limpio estilo Handwell */}
      <div>
        <nav aria-label="Ruta" className="mb-2">
          <ol className="flex items-center gap-1.5 text-[13px] text-muted">
            <li>Gestión</li>
            <li>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </li>
            <li className="font-medium text-fg">Platillos</li>
          </ol>
        </nav>

        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-[32px] font-bold leading-tight tracking-[-0.02em] text-fg">
              Platillos
            </h1>
            <p className="mt-1 text-[14px] text-muted">
              Platos registrados en la carta, precios, márgenes y rendimiento de ventas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="outline"
              leftIcon={<Download className="h-4 w-4" />}
              onClick={handleExport}
              className="shadow-sm"
            >
              Exportar
            </Button>
            <Button
              variant="pri"
              leftIcon={<Plus className="h-4 w-4" />}
              onClick={() => handleOpenDrawer()}
              className="shadow-sm"
            >
              Nuevo platillo
            </Button>
          </div>
        </div>
      </div>

      {/* 4 Tarjetas KPI minimalistas */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex min-h-[126px] flex-col justify-between rounded-[16px] border border-line bg-surface-2/90 px-5 py-5 dark:bg-surface">
          <div>
            <span className="text-[13px] font-medium text-muted">Platillos</span>
            <div className="tnum mt-2.5 font-display text-[28px] font-bold leading-none tracking-tight text-fg">
              {metrics.total}
            </div>
          </div>
          <span className="mt-4 text-[12.5px] text-muted">
            {metrics.addedThisMonth} agregados este mes
          </span>
        </div>

        <div className="flex min-h-[126px] flex-col justify-between rounded-[16px] border border-line bg-surface-2/90 px-5 py-5 dark:bg-surface">
          <div>
            <span className="text-[13px] font-medium text-muted">Ventas generadas</span>
            <div className="tnum mt-2.5 font-display text-[28px] font-bold leading-none tracking-tight text-fg">
              {formatMoney(metrics.totalMenuRevenue)}
            </div>
          </div>
          <span className="mt-4 text-[12.5px] text-muted">desde su registro</span>
        </div>

        <div className="flex min-h-[126px] flex-col justify-between rounded-[16px] border border-line bg-surface-2/90 px-5 py-5 dark:bg-surface">
          <div>
            <span className="text-[13px] font-medium text-muted">Margen promedio</span>
            <div className="tnum mt-2.5 font-display text-[28px] font-bold leading-none tracking-tight text-fg">
              {metrics.avgMargin}%
            </div>
          </div>
          <span className="mt-4 text-[12.5px] text-muted">sobre precio de carta</span>
        </div>

        <div className="flex min-h-[126px] flex-col justify-between rounded-[16px] border border-line bg-surface-2/90 px-5 py-5 dark:bg-surface">
          <div>
            <span className="text-[13px] font-medium text-muted">Agotados</span>
            <div className="tnum mt-2.5 font-display text-[28px] font-bold leading-none tracking-tight text-fg">
              {metrics.inactiveCount}
            </div>
          </div>
          <span className="mt-4 text-[12.5px] text-muted">fuera de carta hoy</span>
        </div>
      </div>

      {/* Contenedor blanco unificado: Filtros + Tabla */}
      <div className="overflow-hidden rounded-[18px] border border-line bg-surface shadow-[0_1px_3px_rgba(16,24,40,0.03)]">
        {/* Barra de herramientas integrada */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Buscar nombre o categoría…"
              wrapperClassName="w-full sm:w-[280px]"
              className="h-9 rounded-[10px] border-line bg-surface text-[13.5px]"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              {filterPills.map((pill) => {
                const active = statusFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setStatusFilter(pill.id)}
                    className={`inline-flex h-9 items-center gap-2 rounded-[10px] border px-3 text-[13px] transition-colors ${
                      active
                        ? 'border-ink bg-ink font-semibold text-ink-on'
                        : 'border-line bg-surface font-medium text-fg hover:bg-surface-2'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span
                      className={`tnum inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11.5px] font-semibold leading-none ${
                        active
                          ? 'bg-white/15 text-ink-on dark:bg-black/15'
                          : 'bg-surface-2 text-muted'
                      }`}
                    >
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="w-full sm:w-auto">
            <select
              aria-label="Filtrar por categoría"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="field h-9 w-full rounded-[10px] py-0 pl-3 pr-8 text-[13px] font-medium sm:w-auto"
            >
              <option value="all">Todas las categorías</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Tabla limpia */}
        <div className="custom-scrollbar overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-surface text-[12.5px] font-medium text-muted">
                <th className="select-none py-3 pl-5 pr-4">
                  <SortHeader label="Platillo" columnKey="name" />
                </th>
                <th className="select-none px-4 py-3 font-medium">Categoría</th>
                <th className="select-none px-4 py-3 text-right">
                  <SortHeader label="Vendidos" columnKey="sold" align="right" />
                </th>
                <th className="select-none px-4 py-3 text-right">
                  <SortHeader label="Hoy" columnKey="today" align="right" />
                </th>
                <th className="select-none px-4 py-3">
                  <SortHeader label="Margen" columnKey="margin" />
                </th>
                <th className="select-none px-4 py-3 text-right">
                  <SortHeader label="Precio" columnKey="price" align="right" />
                </th>
                <th className="select-none px-4 py-3">
                  <SortHeader label="Agregado" columnKey="created_at" />
                </th>
                <th className="select-none py-3 pl-4 pr-5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading &&
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={`sk-${i}`}>
                    <td className="py-3.5 pl-5 pr-4">
                      <div className="flex items-center gap-3.5">
                        <Skeleton className="h-9 w-9 rounded-full" />
                        <div className="space-y-1.5">
                          <Skeleton className="h-3.5 w-36" />
                          <Skeleton className="h-3 w-28" />
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5"><Skeleton className="h-3.5 w-20" /></td>
                    <td className="px-4 py-3.5"><Skeleton className="ml-auto h-3.5 w-8" /></td>
                    <td className="px-4 py-3.5"><Skeleton className="ml-auto h-3.5 w-8" /></td>
                    <td className="px-4 py-3.5"><Skeleton className="h-3.5 w-24" /></td>
                    <td className="px-4 py-3.5"><Skeleton className="ml-auto h-3.5 w-16" /></td>
                    <td className="px-4 py-3.5"><Skeleton className="h-3.5 w-20" /></td>
                    <td className="py-3.5 pl-4 pr-5"><Skeleton className="h-6 w-16 rounded-full" /></td>
                  </tr>
                ))}

              {!loading &&
                filteredAndSortedDishes.map((dish) => {
                  const stats = dishStats[dish.id] || {
                    totalSold: 0,
                    soldToday: 0,
                    totalRevenue: 0,
                  };
                  const costPct = Number(dish.percentage ?? 30);
                  const estimatedCost = dish.price * (costPct / 100);
                  const marginPct = Math.max(0, 100 - costPct);
                  const filledStars = Math.max(1, Math.min(5, Math.round((marginPct / 100) * 5)));
                  const taxKey = (dish.tax_classification || '18') as TaxClassification;
                  const taxLabel = TAX_CLASSIFICATION_LABELS[taxKey] || 'ITBIS 18%';

                  return (
                    <tr
                      key={dish.id}
                      onClick={() => handleOpenDrawer(dish)}
                      className="group cursor-pointer transition-colors hover:bg-surface-2/50"
                    >
                      <td className="py-3.5 pl-5 pr-4">
                        <div className="flex items-center gap-3.5">
                          <span
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line/80 bg-surface-2 text-[12px] font-semibold text-fg"
                            aria-hidden
                          >
                            {getDishInitials(dish.name)}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-semibold leading-snug text-fg">
                              {dish.name}
                            </div>
                            <div className="truncate text-[12.5px] leading-snug text-muted">
                              Costo {costPct}% ({formatMoney(estimatedCost)}) · {taxLabel}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5 text-[13.5px] text-muted">
                        {dish.categories?.name || 'Sin categoría'}
                      </td>

                      <td className="tnum whitespace-nowrap px-4 py-3.5 text-right text-[13.5px] font-semibold text-fg">
                        {stats.totalSold}
                      </td>

                      <td className="tnum whitespace-nowrap px-4 py-3.5 text-right text-[13.5px] font-semibold text-fg">
                        {stats.soldToday}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <div className="inline-flex items-center gap-0.5" title={`Margen de ganancia: ${marginPct.toFixed(0)}%`}>
                          {[1, 2, 3, 4, 5].map((idx) => (
                            <Star
                              key={idx}
                              className={`h-3.5 w-3.5 ${
                                idx <= filledStars
                                  ? 'fill-ink text-ink'
                                  : 'fill-line text-line'
                              }`}
                            />
                          ))}
                          <span className="tnum ml-1.5 text-[13.5px] font-semibold text-fg">
                            {marginPct.toFixed(0)}%
                          </span>
                        </div>
                      </td>

                      <td
                        className="tnum whitespace-nowrap px-4 py-3.5 text-right text-[13.5px] font-semibold text-fg"
                        title={
                          stats.totalRevenue > 0
                            ? `Ingresos acumulados: ${formatMoney(stats.totalRevenue)}`
                            : undefined
                        }
                      >
                        {formatMoney(dish.price)}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5 text-[13.5px] text-muted">
                        {formatShortDate(dish.created_at)}
                      </td>

                      <td className="whitespace-nowrap py-3.5 pl-4 pr-5">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleAvailable(dish, !dish.is_active);
                            }}
                            title="Clic para cambiar disponibilidad"
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold transition-opacity hover:opacity-80 ${
                              dish.is_active
                                ? 'bg-ok-soft text-ok'
                                : 'bg-surface-2 text-muted'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                dish.is_active ? 'bg-ok' : 'bg-muted'
                              }`}
                            />
                            {dish.is_active ? 'Activo' : 'Agotado'}
                          </button>

                          <div className="flex items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <IconButton
                              label="Editar platillo"
                              size="sm"
                              variant="ghost"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenDrawer(dish);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </IconButton>
                            <IconButton
                              label="Eliminar platillo"
                              size="sm"
                              variant="ghost"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteDish(dish);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-bad" />
                            </IconButton>
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>

          {!loading && filteredAndSortedDishes.length === 0 && (
            <EmptyState
              compact
              icon={<UtensilsCrossed className="h-6 w-6" />}
              title="No se encontraron platillos"
              description="Ajusta los filtros de búsqueda o registra un nuevo platillo en la carta."
              action={
                <div className="flex items-center gap-2">
                  {(search || statusFilter !== 'all' || selectedCategory !== 'all') && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearch('');
                        setStatusFilter('all');
                        setSelectedCategory('all');
                      }}
                    >
                      Limpiar filtros
                    </Button>
                  )}
                  <Button variant="pri" size="sm" onClick={() => handleOpenDrawer()}>
                    Nuevo platillo
                  </Button>
                </div>
              }
            />
          )}
        </div>
      </div>

      {/* ---------------- DRAWER DE CREAR / EDITAR PLATILLO ---------------- */}
      <Drawer
        open={dishDrawerOpen}
        onClose={() => setDishDrawerOpen(false)}
        title={editingDish ? `Editar: ${editingDish.name}` : 'Nuevo Platillo'}
        eyebrow="Carta del Menú"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {editingDish && (
                <Button
                  variant="danger"
                  size="sm"
                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => handleDeleteDish(editingDish)}
                >
                  Eliminar
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => setDishDrawerOpen(false)}>
                Cancelar
              </Button>
              <Button variant="pri" loading={savingDish} onClick={handleSaveDish}>
                Guardar platillo
              </Button>
            </div>
          </div>
        }
      >
        <form onSubmit={handleSaveDish} className="space-y-4">
          <div>
            <label className="field-label">Nombre del Platillo</label>
            <input
              type="text"
              required
              placeholder="Ej: Mofongo con Camarones"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="field"
            />
          </div>

          <div>
            <label className="field-label">Categoría</label>
            <select
              required
              value={formData.category_id}
              onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
              className="field"
            >
              <option value="">Selecciona una categoría...</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">Precio de Venta</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="0.00"
                value={formData.price}
                onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                className="field"
              />
            </div>

            <div>
              <label className="field-label">Costo Estimado (%)</label>
              <input
                type="number"
                step="1"
                min="0"
                max="100"
                required
                placeholder="30"
                value={formData.percentage}
                onChange={(e) => setFormData({ ...formData, percentage: e.target.value })}
                className="field"
              />
              <span className="mt-1 block text-[11.5px] text-muted">
                Costo: {formatMoney(previewCostAmt)} · Margen: {previewMarginPct.toFixed(0)}%
              </span>
            </div>
          </div>

          <div>
            <label className="field-label">Clasificación Fiscal (DGII e-CF)</label>
            <select
              value={formData.tax_classification}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  tax_classification: e.target.value as TaxClassification,
                })
              }
              className="field"
            >
              {(Object.entries(TAX_CLASSIFICATION_LABELS) as Array<[TaxClassification, string]>).map(
                ([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="flex items-center justify-between rounded-[12px] border border-line bg-surface-2/60 px-3.5 py-3">
            <div>
              <span className="block text-[13px] font-medium text-fg">Disponible en carta</span>
              <span className="block text-[12px] text-muted">
                Controla si el platillo aparece disponible para ordenar.
              </span>
            </div>
            <Switch
              checked={formData.is_active}
              onChange={(checked) => setFormData({ ...formData, is_active: checked })}
              label="Disponible en carta"
            />
          </div>
        </form>
      </Drawer>
    </div>
  );
}
