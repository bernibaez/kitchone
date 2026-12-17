import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useConfig } from '../contexts/ConfigContext';
import { useToast } from '../components/ui/Toast';
import {
  Button,
  IconButton,
  Tag,
  Drawer,
  DetailRow,
  SearchInput,
  EmptyState,
} from '../components/ui';
import { formatClock, shortOrder, UI_EVENTS } from '../lib/format';
import { getDishIcon } from '../lib/dishIcons';
import {
  Plus,
  Minus,
  Trash2,
  Receipt,
  CreditCard,
  Banknote,
  Smartphone,
  Layers,
  Eye,
  Lock,
  Unlock,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  LayoutGrid,
  Pause,
  ShoppingBag,
  UserPlus,
  ChevronRight,
  Wifi,
  Send,
  Printer,
  Delete,
  Check,
  X,
  Percent,
  MoreHorizontal,
  ClipboardList,
} from 'lucide-react';
import { generateInvoicePDF, type InvoiceItem } from '../lib/invoice';
import { updateQuotationStatus } from '../lib/quotations';
import { emitEcfDocument, getFiscalProfile } from '../lib/ecf/service';
import type { EcfType, FiscalProfile, ServiceType, TaxClassification } from '../lib/ecf/types';
import { validateRncOrCedula } from '../lib/ecf/validators';

interface Dish {
  id: string;
  name: string;
  price: number;
  percentage: number;
  is_active: boolean;
  category_id?: string | null;
  tax_classification?: TaxClassification | null;
  categories?: { id?: string; name: string } | null;
}

interface Category {
  id: string;
  name: string;
}

interface CustomerOption {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
}

interface CartItem extends Dish {
  quantity: number;
  sourceOrderId?: string | null;
  sourceComponents?: Array<{
    dish_id: string;
    name: string;
    price: number;
    percentage: number;
    quantity: number;
  }>;
}

interface ParkedTicket {
  id: string;
  code: string;
  createdAt: string;
  cart: CartItem[];
  customerName: string;
  customerRnc: string;
  ecfType: EcfType;
  serviceType: ServiceType;
  discountInput: string;
}

interface CompletedSaleSummary {
  saleNumber: string;
  date: Date;
  items: InvoiceItem[];
  subtotal: number;
  discount: number;
  tax: number;
  taxRatePercent: number;
  total: number;
  paymentMethod: 'cash' | 'card' | 'transaction';
  moneyReceived: number;
  change: number;
  customerName?: string;
  customerRnc?: string;
  transferRef?: string;
  encf?: string | null;
  ecfStatus?: string | null;
  securityCode?: string | null;
  qrUrl?: string | null;
  remainingInTicket: number;
}

interface SalesProps {
  onNavigate?: (page: string) => void;
}

const PARKED_STORAGE_KEY = 'kitchone_parked_tickets';

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transaction: 'Transferencia',
};

const SERVICE_LABELS: Record<ServiceType, string> = {
  mesa: 'Mesa',
  llevar: 'Para llevar',
  delivery: 'Delivery',
};

function generateTicketCode(): string {
  const num = Math.floor(10000 + Math.random() * 89999);
  return `T-${num}`;
}

function parseMoneyInput(raw: string): number {
  const cleaned = raw.replace(/\s/g, '').replace(',', '.');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function buildInvoiceLineItems(items: CartItem[]): InvoiceItem[] {
  const out: InvoiceItem[] = [];
  for (const item of items) {
    if (item.sourceOrderId && item.sourceComponents?.length) {
      for (const c of item.sourceComponents) {
        out.push({
          name: c.name,
          quantity: c.quantity,
          price: c.price,
          lineTotal: c.price * c.quantity,
        });
      }
    } else {
      out.push({
        name: item.name,
        quantity: item.quantity,
        price: item.price,
        lineTotal: item.price * item.quantity,
      });
    }
  }
  return out;
}

function computeQuickCashAmounts(total: number): [number, number] {
  if (total <= 0) return [500, 1000];
  const step = total < 200 ? 50 : total < 1000 ? 100 : 500;
  let q1 = Math.ceil(total / step) * step;
  if (q1 <= total) q1 += step;
  const step2 = q1 < 500 ? 100 : q1 < 2000 ? 500 : 1000;
  let q2 = Math.ceil((q1 + 1) / step2) * step2;
  if (q2 <= q1) q2 = q1 + step2;
  return [q1, q2];
}

export default function Sales({ onNavigate }: SalesProps) {
  void onNavigate;
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const { formatMoney, config } = useConfig();

  const [dishes, setDishes] = useState<Dish[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [popularity, setPopularity] = useState<Record<string, number>>({});
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [fiscalProfile, setFiscalProfile] = useState<FiscalProfile | null>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [ticketCode, setTicketCode] = useState<string>(() => generateTicketCode());
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRail, setSelectedRail] = useState<string>('all'); // 'all' | 'orders' | categoryId
  const [sortBy, setSortBy] = useState<'popular' | 'name' | 'price_asc' | 'price_desc'>('popular');

  // Resumen de ventas de hoy en el riel lateral
  const [todayStats, setTodayStats] = useState<{ count: number; total: number; lastLabel: string }>({
    count: 0,
    total: 0,
    lastLabel: 'Sin ventas hoy',
  });

  // Tickets en espera (Parked)
  const [parkedTickets, setParkedTickets] = useState<ParkedTicket[]>(() => {
    try {
      const raw = localStorage.getItem(PARKED_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as ParkedTicket[]) : [];
    } catch {
      return [];
    }
  });
  const [showParkedDrawer, setShowParkedDrawer] = useState(false);

  // Cliente, Comprobante y Servicio
  const [customerName, setCustomerName] = useState<string>('');
  const [customerRnc, setCustomerRnc] = useState<string>('');
  const [ecfType, setEcfType] = useState<EcfType>('E32');
  const [serviceType, setServiceType] = useState<ServiceType>('mesa');
  const [showCustomerDrawer, setShowCustomerDrawer] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showTicketMenu, setShowTicketMenu] = useState(false);

  // Descuento
  const [discountDraft, setDiscountDraft] = useState('');
  const [appliedDiscountRaw, setAppliedDiscountRaw] = useState('');

  // Undo bar al quitar ítem
  const [recentlyRemoved, setRecentlyRemoved] = useState<CartItem | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  // Modal de Pago + Recibo completado
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [paymentTab, setPaymentTab] = useState<'card' | 'cash' | 'transaction' | 'split'>('card');
  const [splitMethod, setSplitMethod] = useState<'cash' | 'card' | 'transaction'>('card');
  const [splitMode, setSplitMode] = useState<'equal' | 'items'>('equal');
  const [splitWays, setSplitWays] = useState<number>(2);
  const [selectedSplitIds, setSelectedSplitIds] = useState<Set<string>>(new Set());
  const [moneyReceived, setMoneyReceived] = useState<string>('');
  const [transferRef, setTransferRef] = useState<string>('');
  const [cardApproved, setCardApproved] = useState(false);
  const [completedSale, setCompletedSale] = useState<CompletedSaleSummary | null>(null);
  const [processingCheckout, setProcessingCheckout] = useState(false);

  // Edición de venta / Cotización
  const [editSaleId, setEditSaleId] = useState<string | null>(null);
  const [editingSaleNumber, setEditingSaleNumber] = useState<string | null>(null);
  const [pendingQuoteId, setPendingQuoteId] = useState<string | null>(null);

  // Drawers auxiliares (Caja y Vista Previa de Comanda)
  const [showOpenCashDrawer, setShowOpenCashDrawer] = useState(false);
  const [showCloseCashDrawer, setShowCloseCashDrawer] = useState(false);
  const [showOrderPreviewDrawer, setShowOrderPreviewDrawer] = useState(false);

  // Órdenes terminadas
  const [finishedOrders, setFinishedOrders] = useState<Array<{
    id: string;
    order_number: string;
    table_number: string;
    items: Array<{ name: string; price: number; percentage: number; quantity: number; dish_id: string }>;
  }>>([]);
  const [previewOrder, setPreviewOrder] = useState<{
    id: string;
    order_number: string;
    table_number: string;
    items: Array<{ name: string; price: number; percentage: number; quantity: number; dish_id: string }>;
  } | null>(null);

  // Control de Caja
  const [isCashOpen, setIsCashOpen] = useState(false);
  const [currentCashOpening, setCurrentCashOpening] = useState<any>(null);
  const [openingAmount, setOpeningAmount] = useState<string>('');
  const [openingNotes, setOpeningNotes] = useState<string>('');
  const [closingNotes, setClosingNotes] = useState<string>('');

  // Persistir tickets en espera
  useEffect(() => {
    try {
      localStorage.setItem(PARKED_STORAGE_KEY, JSON.stringify(parkedTickets));
    } catch {
      /* sin almacenamiento */
    }
  }, [parkedTickets]);

  const loadTodayStats = useCallback(async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      const { data, error } = await supabase
        .from('sales')
        .select('total, created_at')
        .gte('created_at', today)
        .order('created_at', { ascending: false });

      if (error) throw error;
      const rows = (data || []) as Array<{ total: number; created_at: string }>;
      const total = rows.reduce((s, r) => s + (Number(r.total) || 0), 0);
      const lastLabel = rows[0]?.created_at
        ? `Última ${formatClock(rows[0].created_at)}`
        : 'Sin ventas hoy';
      setTodayStats({ count: rows.length, total, lastLabel });
    } catch {
      // silencioso
    }
  }, []);

  const checkCashStatus = useCallback(async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      const { data, error } = await supabase
        .from('cash_openings')
        .select('*')
        .gte('opened_at', today)
        .order('opened_at', { ascending: false })
        .limit(1);

      if (error) throw error;

      if (data && data.length > 0) {
        const opening = data[0];
        const { data: closingData, error: closingError } = await supabase
          .from('cash_closings')
          .select('*')
          .eq('opening_id', opening.id)
          .single();

        if (closingError && closingError.code !== 'PGRST116') {
          throw closingError;
        }

        if (!closingData) {
          setIsCashOpen(true);
          setCurrentCashOpening(opening);
        } else {
          setIsCashOpen(false);
          setCurrentCashOpening(null);
        }
      } else {
        setIsCashOpen(false);
        setCurrentCashOpening(null);
      }
    } catch (error) {
      console.error('Error checking cash status:', error);
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      const [dishesRes, catsRes, popRes, custRes] = await Promise.all([
        supabase.from('dishes').select('*, categories(id, name)').order('name'),
        supabase.from('categories').select('id, name').eq('is_active', true).order('name'),
        supabase.from('sale_items').select('dish_id, quantity'),
        supabase.from('customers').select('id, name, phone, email, notes').eq('is_active', true).order('name').limit(100),
      ]);

      if (!dishesRes.error && dishesRes.data) {
        const mapped: Dish[] = dishesRes.data.map((d: any) => ({
          ...d,
          categories: Array.isArray(d.categories) ? d.categories[0] : d.categories,
        }));
        setDishes(mapped);
      }
      if (!catsRes.error && catsRes.data) setCategories(catsRes.data);
      if (!popRes.error && popRes.data) {
        const map: Record<string, number> = {};
        popRes.data.forEach((r: any) => {
          if (r.dish_id) map[r.dish_id] = (map[r.dish_id] || 0) + (Number(r.quantity) || 0);
        });
        setPopularity(map);
      }
      if (!custRes.error && custRes.data) setCustomers(custRes.data as CustomerOption[]);
    } catch (error) {
      console.error('Error loading POS catalog:', error);
    }

    try {
      const fp = await getFiscalProfile();
      setFiscalProfile(fp);
    } catch {
      // Perfil fiscal opcional
    }
  }, []);

  const loadFinishedOrders = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('orders')
        .select(`
          id,
          order_number,
          tables(table_number),
          order_items(
            quantity,
            dishes(
              id,
              name,
              price,
              percentage,
              categories(name)
            )
          )
        `)
        .in('status', ['terminado', 'entregado'])
        .order('created_at', { ascending: true });

      if (error) throw error;
      const mapped = (data || []).map((o: any) => ({
        id: o.id,
        order_number: o.order_number,
        table_number: o.tables?.table_number || '',
        items: (o.order_items || []).map((it: any) => ({
          name: it.dishes?.name,
          price: it.dishes?.price,
          percentage: it.dishes?.percentage ?? 0,
          quantity: it.quantity,
          dish_id: it.dishes?.id,
        })),
      }));
      setFinishedOrders(mapped);
    } catch (error) {
      console.error('Error loading finished orders:', error);
    }
  }, []);

  const loadSaleForEdit = useCallback(async (id: string) => {
    try {
      const { data, error } = await supabase
        .from('sales')
        .select(`
          id,
          sale_number,
          subtotal,
          tax_amount,
          total,
          payment_method,
          money_received,
          change,
          customer_name,
          sale_items(
            dish_id,
            dish_name,
            quantity,
            price,
            percentage
          )
        `)
        .eq('id', id)
        .single();

      if (error) throw error;
      if (data) {
        const sale = data as any;
        setEditSaleId(sale.id);
        setEditingSaleNumber(sale.sale_number);
        setPaymentTab((sale.payment_method as any) || 'cash');
        setMoneyReceived(typeof sale.money_received === 'number' ? String(sale.money_received) : '');
        setCustomerName(sale.customer_name || '');
        const items: CartItem[] = (sale.sale_items || []).map((i: any) => ({
          id: i.dish_id,
          name: i.dish_name,
          price: i.price,
          percentage: i.percentage ?? 0,
          is_active: true,
          quantity: i.quantity,
        }));
        setCart(items);
        toast({ title: `Factura ${sale.sale_number} cargada para edición`, tone: 'info' });
      }
    } catch (error) {
      console.error('Error loading sale for edit:', error);
      toast({ title: 'Error al cargar venta para edición', tone: 'bad' });
    } finally {
      sessionStorage.removeItem('edit_sale_id');
    }
  }, [toast]);

  useEffect(() => {
    loadCatalog();
    checkCashStatus();
    loadFinishedOrders();
    loadTodayStats();

    const channel = supabase
      .channel('sales-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        loadFinishedOrders();
      })
      .subscribe();

    const id = sessionStorage.getItem('edit_sale_id');
    if (id) loadSaleForEdit(id);

    const quotePayloadRaw = sessionStorage.getItem('quote_to_sale');
    if (quotePayloadRaw) {
      try {
        const quotePayload = JSON.parse(quotePayloadRaw);
        if (quotePayload.quotationId) setPendingQuoteId(quotePayload.quotationId);
        if (quotePayload.customerName) setCustomerName(quotePayload.customerName);
        if (Array.isArray(quotePayload.items) && quotePayload.items.length > 0) {
          const mappedItems: CartItem[] = quotePayload.items.map((it: any) => ({
            id: it.dish_id || `quote-${Date.now()}-${Math.random()}`,
            name: it.name,
            price: it.price,
            percentage: it.discount_percent ?? 0,
            is_active: true,
            quantity: it.quantity,
          }));
          setCart(mappedItems);
        }
        toast({
          title: `Cotización ${quotePayload.quoteNumber || ''} cargada en caja`,
          message: 'Listo para registrar el pago o factura.',
          tone: 'ok',
        });
      } catch (e) {
        console.error('Error loading quote into sales cart:', e);
      } finally {
        sessionStorage.removeItem('quote_to_sale');
      }
    }

    return () => {
      supabase.removeChannel(channel);
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, [loadCatalog, checkCashStatus, loadFinishedOrders, loadTodayStats, loadSaleForEdit, toast]);

  // Manejo de apertura de caja
  const handleOpenCash = async () => {
    try {
      const amount = parseMoneyInput(openingAmount);
      const { data: openingNumData, error: openingNumError } = await supabase.rpc('get_next_cash_opening_number');
      if (openingNumError) throw openingNumError;

      const { data, error } = await supabase
        .from('cash_openings')
        .insert({
          opening_number: openingNumData,
          opening_amount: amount,
          notes: openingNotes || null,
          opened_by: user?.id,
        } as any)
        .select()
        .single();

      if (error) throw error;

      setIsCashOpen(true);
      setCurrentCashOpening(data);
      setShowOpenCashDrawer(false);
      setOpeningAmount('');
      setOpeningNotes('');
      window.dispatchEvent(new CustomEvent(UI_EVENTS.cashChanged));
      toast({ title: `Caja abierta con ${formatMoney(amount)}`, tone: 'ok' });
    } catch (error: any) {
      toast({ title: 'No se pudo abrir la caja', message: error.message, tone: 'bad' });
    }
  };

  // Manejo de cierre de caja
  const handleCloseCash = async () => {
    try {
      if (!currentCashOpening) {
        toast({ title: 'No hay una caja abierta', tone: 'warn' });
        return;
      }

      const today = new Date().toISOString().split('T')[0];
      const { data: salesData, error: salesError } = await supabase
        .from('sales')
        .select('total, payment_method')
        .gte('created_at', today);

      if (salesError) throw salesError;

      const totalSales = (salesData || []).reduce((sum: number, sale: any) => sum + (sale.total || 0), 0);
      const cashAmount = (salesData || []).filter((s: any) => s.payment_method === 'cash').reduce((sum: number, s: any) => sum + (s.total || 0), 0);
      const transactionAmount = (salesData || []).filter((s: any) => s.payment_method === 'transaction').reduce((sum: number, s: any) => sum + (s.total || 0), 0);
      const cardAmount = (salesData || []).filter((s: any) => s.payment_method === 'card').reduce((sum: number, s: any) => sum + (s.total || 0), 0);

      const expectedCash = currentCashOpening.opening_amount + cashAmount;
      const { data: closingNumData, error: closingNumError } = await supabase.rpc('get_next_cash_closing_number');
      if (closingNumError) throw closingNumError;

      const { error } = await supabase.from('cash_closings').insert({
        closing_number: closingNumData,
        opening_id: currentCashOpening.id,
        total_sales: totalSales,
        cash_amount: cashAmount,
        transaction_amount: transactionAmount,
        card_amount: cardAmount,
        expected_cash: expectedCash,
        difference: 0,
        notes: closingNotes || null,
        closed_by: user?.id,
      } as any);

      if (error) throw error;

      setIsCashOpen(false);
      setCurrentCashOpening(null);
      setShowCloseCashDrawer(false);
      setClosingNotes('');
      window.dispatchEvent(new CustomEvent(UI_EVENTS.cashChanged));
      toast({ title: `Cierre de caja ${closingNumData} registrado`, tone: 'ok' });
    } catch (error: any) {
      toast({ title: 'No se pudo cerrar la caja', message: error.message, tone: 'bad' });
    }
  };

  // Carrito
  const addToCart = (dish: Dish) => {
    if (!dish.is_active) return;
    setCart((prev) => {
      const existing = prev.find((i) => i.id === dish.id && !i.sourceOrderId);
      if (existing) {
        return prev.map((i) => (i.id === dish.id && !i.sourceOrderId ? { ...i, quantity: i.quantity + 1 } : i));
      }
      return [...prev, { ...dish, quantity: 1 }];
    });
  };

  const addOrderToCart = (order: {
    id: string;
    order_number: string;
    table_number: string;
    items: Array<{ name: string; price: number; percentage: number; quantity: number; dish_id: string }>;
  }) => {
    const exists = cart.find((i) => i.sourceOrderId === order.id);
    if (exists) {
      toast({ title: `La orden #${shortOrder(order.order_number)} ya está en el ticket`, tone: 'info' });
      return;
    }
    const total = order.items.reduce((sum, it) => sum + it.price * it.quantity, 0);
    const components = order.items.map((it) => ({
      dish_id: it.dish_id,
      name: it.name,
      price: it.price,
      percentage: it.percentage,
      quantity: it.quantity,
    }));
    setCart((prev) => [
      ...prev,
      {
        id: `order:${order.id}`,
        name: `Orden #${shortOrder(order.order_number)}${order.table_number ? ` · Mesa ${order.table_number}` : ''}`,
        price: total,
        percentage: 0,
        is_active: true,
        quantity: 1,
        sourceOrderId: order.id,
        sourceComponents: components,
      },
    ]);
    setServiceType(order.table_number ? 'mesa' : 'llevar');
  };

  const removeFromCartWithUndo = (item: CartItem) => {
    setCart((prev) => prev.filter((i) => i.id !== item.id));
    setRecentlyRemoved(item);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setRecentlyRemoved(null);
    }, 5000);
  };

  const handleUndoRemove = () => {
    if (!recentlyRemoved) return;
    setCart((prev) => {
      if (prev.some((i) => i.id === recentlyRemoved.id)) return prev;
      return [...prev, recentlyRemoved];
    });
    setRecentlyRemoved(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
  };

  const updateQuantity = (id: string, qty: number) => {
    const found = cart.find((i) => i.id === id);
    if (!found) return;
    if (qty <= 0) {
      removeFromCartWithUndo(found);
    } else {
      setCart((prev) => prev.map((i) => (i.id === id ? { ...i, quantity: qty } : i)));
    }
  };

  // Pausar (Park) ticket actual
  const handleParkCurrentTicket = () => {
    if (cart.length === 0) return;
    const parked: ParkedTicket = {
      id: `park-${Date.now()}`,
      code: editingSaleNumber || ticketCode,
      createdAt: new Date().toISOString(),
      cart,
      customerName,
      customerRnc,
      ecfType,
      serviceType,
      discountInput: appliedDiscountRaw,
    };
    setParkedTickets((prev) => [parked, ...prev]);
    setCart([]);
    setCustomerName('');
    setCustomerRnc('');
    setEcfType('E32');
    setAppliedDiscountRaw('');
    setDiscountDraft('');
    setEditSaleId(null);
    setEditingSaleNumber(null);
    setTicketCode(generateTicketCode());
    toast({ title: `Ticket ${parked.code} puesto en espera`, tone: 'info' });
  };

  const handleResumeParkedTicket = (parked: ParkedTicket) => {
    setCart(parked.cart);
    setCustomerName(parked.customerName);
    setCustomerRnc(parked.customerRnc);
    setEcfType(parked.ecfType);
    setServiceType(parked.serviceType);
    setAppliedDiscountRaw(parked.discountInput);
    setDiscountDraft(parked.discountInput);
    setTicketCode(parked.code);
    setParkedTickets((prev) => prev.filter((p) => p.id !== parked.id));
    setShowParkedDrawer(false);
    toast({ title: `Ticket ${parked.code} retomado`, tone: 'ok' });
  };

  // Cálculos financieros
  const taxPct = config?.tax_percentage ?? 18;
  const computeTotalsForItems = useCallback(
    (items: CartItem[], discountStr: string) => {
      const grossSubtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
      let discount = 0;
      const trimmed = discountStr.trim();
      if (trimmed) {
        if (trimmed.endsWith('%')) {
          const p = parseMoneyInput(trimmed.slice(0, -1));
          discount = Math.min(grossSubtotal, Math.round(grossSubtotal * (Math.max(0, Math.min(100, p)) / 100) * 100) / 100);
        } else {
          discount = Math.min(grossSubtotal, Math.max(0, parseMoneyInput(trimmed)));
        }
      }
      const subtotal = Math.max(0, Math.round((grossSubtotal - discount) * 100) / 100);
      const tax = Math.round(subtotal * (taxPct / 100) * 100) / 100;
      const total = Math.round((subtotal + tax) * 100) / 100;
      return { grossSubtotal, discount, subtotal, tax, total };
    },
    [taxPct]
  );

  const ticketTotals = useMemo(
    () => computeTotalsForItems(cart, appliedDiscountRaw),
    [cart, appliedDiscountRaw, computeTotalsForItems]
  );

  // Ítems efectivos a cobrar en el modal (todos o selección en modo Dividir por ítems)
  const itemsToCharge = useMemo(() => {
    if (paymentTab === 'split' && splitMode === 'items' && selectedSplitIds.size > 0) {
      return cart.filter((i) => selectedSplitIds.has(i.id));
    }
    return cart;
  }, [cart, paymentTab, splitMode, selectedSplitIds]);

  const chargeTotals = useMemo(() => {
    const isPartialSplit =
      paymentTab === 'split' &&
      splitMode === 'items' &&
      selectedSplitIds.size > 0 &&
      selectedSplitIds.size < cart.length;
    return computeTotalsForItems(itemsToCharge, isPartialSplit ? '' : appliedDiscountRaw);
  }, [itemsToCharge, paymentTab, splitMode, selectedSplitIds, cart.length, appliedDiscountRaw, computeTotalsForItems]);

  const [quickCash1, quickCash2] = useMemo(
    () => computeQuickCashAmounts(chargeTotals.total),
    [chargeTotals.total]
  );

  const tenderedAmount = parseMoneyInput(moneyReceived);
  const changeDue = Math.max(0, Math.round((tenderedAmount - chargeTotals.total) * 100) / 100);

  const openCheckoutModal = () => {
    if (cart.length === 0) {
      toast({ title: 'Ticket vacío', message: 'Agrega platillos o comandas antes de cobrar.', tone: 'warn' });
      return;
    }
    setCompletedSale(null);
    setCardApproved(false);
    setMoneyReceived('');
    setTransferRef('');
    setSelectedSplitIds(new Set(cart.map((c) => c.id)));
    setPaymentTab('card');
    setShowCheckoutModal(true);
  };

  // Teclado físico cuando el modal de pago está en modo Efectivo
  useEffect(() => {
    if (!showCheckoutModal || completedSale || paymentTab !== 'cash') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (/^[0-9.]$/.test(e.key)) {
        setMoneyReceived((prev) => (prev.length < 10 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        setMoneyReceived((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCheckoutModal, completedSale, paymentTab]);

  const handleKeypadPress = (key: string) => {
    if (key === 'BACK') {
      setMoneyReceived((prev) => prev.slice(0, -1));
      return;
    }
    setMoneyReceived((prev) => {
      if (prev.length >= 10) return prev;
      return prev + key;
    });
  };

  // Finalizar Cobro y Guardar en Supabase + e-CF no bloqueante
  const executeCheckout = async (methodOverride?: 'cash' | 'card' | 'transaction') => {
    const activeItems = itemsToCharge;
    if (activeItems.length === 0) {
      toast({ title: 'Selecciona al menos un ítem para cobrar', tone: 'warn' });
      return;
    }

    const finalMethod: 'cash' | 'card' | 'transaction' =
      methodOverride || (paymentTab === 'split' ? splitMethod : paymentTab);

    if (finalMethod === 'cash' && tenderedAmount < chargeTotals.total) {
      toast({ title: 'Monto insuficiente', message: 'Ingresa un monto igual o mayor al total.', tone: 'warn' });
      return;
    }

    if (ecfType === 'E31' && fiscalProfile?.dgii_status === 'habilitado') {
      const rncCheck = validateRncOrCedula(customerRnc);
      if (!rncCheck.valid) {
        toast({
          title: 'RNC requerido para Crédito Fiscal (E31)',
          message: rncCheck.error || 'Ingresa un RNC o Cédula válido en Agregar cliente.',
          tone: 'warn',
        });
        return;
      }
    }

    setProcessingCheckout(true);
    try {
      if (finalMethod === 'card') {
        setCardApproved(true);
        await new Promise((r) => window.setTimeout(r, 550));
      }

      const { subtotal, discount, tax: taxAmount, total } = chargeTotals;
      const moneyReceivedNum = finalMethod === 'cash' ? tenderedAmount : total;
      const change = finalMethod === 'cash' ? Math.max(0, Math.round((moneyReceivedNum - total) * 100) / 100) : 0;

      const isPartialSplit =
        paymentTab === 'split' &&
        splitMode === 'items' &&
        activeItems.length < cart.length;

      let saleId = !isPartialSplit ? editSaleId : null;
      let saleNumber = !isPartialSplit ? editingSaleNumber : null;

      if (!saleNumber) {
        const { data: saleNumData, error: saleNumError } = await supabase.rpc('get_next_sale_number');
        if (saleNumError) throw saleNumError;
        saleNumber = saleNumData;
      }

      if (saleId) {
        const { error: updateError } = await supabase
          .from('sales')
          .update({
            subtotal,
            tax_amount: taxAmount,
            total,
            payment_method: finalMethod,
            money_received: moneyReceivedNum,
            change,
            customer_name: customerName || null,
          } as any)
          .eq('id', saleId);
        if (updateError) throw updateError;

        await supabase.from('sale_items').delete().eq('sale_id', saleId);
      } else {
        const { data: sale, error: saleError } = await supabase
          .from('sales')
          .insert({
            sale_number: saleNumber,
            subtotal,
            tax_amount: taxAmount,
            total,
            payment_method: finalMethod,
            money_received: moneyReceivedNum,
            change,
            customer_name: customerName || null,
            created_by: user?.id,
          } as any)
          .select()
          .single();
        if (saleError) throw saleError;
        saleId = (sale as any).id;
        saleNumber = (sale as any).sale_number;
      }

      const saleItems: any[] = [];
      activeItems.forEach((item) => {
        if (item.sourceOrderId && item.sourceComponents && item.sourceComponents.length > 0) {
          item.sourceComponents.forEach((c) => {
            saleItems.push({
              sale_id: saleId,
              dish_id: c.dish_id,
              dish_name: c.name,
              quantity: c.quantity,
              price: c.price,
              percentage: c.percentage,
              subtotal: c.price * c.quantity,
            });
          });
        } else {
          saleItems.push({
            sale_id: saleId,
            dish_id: item.id,
            dish_name: item.name,
            quantity: item.quantity,
            price: item.price,
            percentage: item.percentage || 0,
            subtotal: item.price * item.quantity,
          });
        }
      });

      const { error: itemsError } = await supabase.from('sale_items').insert(saleItems);
      if (itemsError) throw itemsError;

      // Actualizar órdenes de cocina a status 'facturada'
      const sourceOrderIds = Array.from(new Set(activeItems.map((i) => i.sourceOrderId).filter(Boolean) as string[]));
      for (const orderId of sourceOrderIds) {
        await supabase.from('orders').update({ status: 'facturada' } as any).eq('id', orderId);
      }

      // Si provino de una cotización, marcarla como facturada
      if (pendingQuoteId && !isPartialSplit) {
        try {
          await updateQuotationStatus(pendingQuoteId, 'facturada', saleId || undefined);
          setPendingQuoteId(null);
        } catch (qErr) {
          console.warn('Error updating quotation to facturada:', qErr);
        }
      }

      // Emisión e-CF no bloqueante si el emisor está habilitado ante DGII
      let encf: string | null = null;
      let ecfStatus: string | null = null;
      let securityCode: string | null = null;
      let qrUrl: string | null = null;

      if (fiscalProfile?.dgii_status === 'habilitado' && saleId) {
        try {
          const ecfLines = saleItems.map((si) => {
            const matchedDish = dishes.find((d) => d.id === si.dish_id);
            return {
              dishId: si.dish_id,
              name: si.dish_name,
              quantity: si.quantity,
              unitPrice: si.price,
              taxClassification: (matchedDish?.tax_classification || '18') as TaxClassification,
            };
          });
          const res = await emitEcfDocument({
            saleId,
            ecfType,
            serviceType,
            buyerRnc: customerRnc || null,
            buyerName: customerName || null,
            lines: ecfLines,
            idempotencyKey: `sale-${saleId}-${ecfType}`,
            globalDiscountAmount: discount,
            createdBy: user?.id,
          });
          encf = res.document.encf;
          ecfStatus = res.document.dgii_status;
          securityCode = res.document.security_code || null;
          qrUrl = res.document.qr_url || null;
        } catch (ecfErr) {
          console.warn('e-CF no emitido en esta venta:', ecfErr);
        }
      }

      const lineItems = buildInvoiceLineItems(activeItems);
      const remainingCart = isPartialSplit
        ? cart.filter((c) => !selectedSplitIds.has(c.id))
        : [];

      setCompletedSale({
        saleNumber: String(saleNumber || ''),
        date: new Date(),
        items: lineItems,
        subtotal,
        discount,
        tax: taxAmount,
        taxRatePercent: taxPct,
        total,
        paymentMethod: finalMethod,
        moneyReceived: moneyReceivedNum,
        change,
        customerName: customerName || undefined,
        customerRnc: customerRnc || undefined,
        transferRef: transferRef || undefined,
        encf,
        ecfStatus,
        securityCode,
        qrUrl,
        remainingInTicket: remainingCart.length,
      });

      setCart(remainingCart);
      if (!isPartialSplit) {
        setCustomerName('');
        setCustomerRnc('');
        setEcfType('E32');
        setAppliedDiscountRaw('');
        setDiscountDraft('');
        setEditSaleId(null);
        setEditingSaleNumber(null);
        setTicketCode(generateTicketCode());
      } else {
        setSelectedSplitIds(new Set(remainingCart.map((c) => c.id)));
      }

      setMoneyReceived('');
      setTransferRef('');
      loadFinishedOrders();
      loadTodayStats();
      window.dispatchEvent(new CustomEvent(UI_EVENTS.ordersChanged));
    } catch (error: any) {
      setCardApproved(false);
      toast({ title: 'Error al procesar la venta', message: error.message, tone: 'bad' });
    } finally {
      setProcessingCheckout(false);
    }
  };

  const handlePrintCompletedReceipt = async () => {
    if (!completedSale) return;
    try {
      const blob = await generateInvoicePDF({
        saleNumber: completedSale.saleNumber,
        customerName: completedSale.customerName,
        subtotal: completedSale.subtotal,
        tax: completedSale.tax,
        taxRatePercent: completedSale.taxRatePercent,
        total: completedSale.total,
        items: completedSale.items,
        date: completedSale.date,
        paymentMethod: completedSale.paymentMethod,
        paymentMethodLabel: PAYMENT_LABELS[completedSale.paymentMethod] || completedSale.paymentMethod,
        moneyReceived: completedSale.moneyReceived,
        change: completedSale.change,
        restaurantName: config?.restaurant_name,
        address: config?.address,
        phone: config?.phone,
        currency: config?.currency || 'DOP',
        invoiceFooter: config?.invoice_footer,
        purchaseMessage: config?.purchase_message,
        socialInstagram: config?.social_instagram,
        socialFacebook: config?.social_facebook,
        socialTwitter: config?.social_twitter,
        paperSize: config?.invoice_paper_size,
        fontSize: config?.invoice_font_size,
        fontFamily: config?.invoice_font_family,
        primaryColor: config?.invoice_primary_color,
        showSocial: config?.invoice_show_social,
        showCustomer: config?.invoice_show_customer,
        businessId: config?.business_id,
        template: config?.invoice_template,
        showQr: config?.invoice_show_qr,
        encf: completedSale.encf,
        buyerRnc: completedSale.customerRnc,
        securityCode: completedSale.securityCode,
        qrUrl: completedSale.qrUrl,
        dgiiStatus: completedSale.ecfStatus,
      });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (err: any) {
      toast({ title: 'Error al generar recibo PDF', message: err.message, tone: 'bad' });
    }
  };

  // Filtros del piso de productos
  const cartQtyByDishId = useMemo(() => {
    const map: Record<string, number> = {};
    cart.forEach((item) => {
      if (!item.sourceOrderId) map[item.id] = (map[item.id] || 0) + item.quantity;
    });
    return map;
  }, [cart]);

  const filteredDishes = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = dishes.filter((d) => {
      const catMatch = selectedRail === 'all' || selectedRail === 'orders' || d.category_id === selectedRail;
      const searchMatch =
        !q ||
        d.name.toLowerCase().includes(q) ||
        (d.categories?.name || '').toLowerCase().includes(q);
      return catMatch && searchMatch;
    });

    return [...list].sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      if (sortBy === 'popular') return (popularity[b.id] || 0) - (popularity[a.id] || 0) || a.name.localeCompare(b.name, 'es');
      if (sortBy === 'price_asc') return a.price - b.price;
      if (sortBy === 'price_desc') return b.price - a.price;
      return a.name.localeCompare(b.name, 'es');
    });
  }, [dishes, selectedRail, searchTerm, sortBy, popularity]);

  const filteredFinishedOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return finishedOrders.filter(
      (o) =>
        !q ||
        o.order_number.toLowerCase().includes(q) ||
        o.table_number.toLowerCase().includes(q)
    );
  }, [finishedOrders, searchTerm]);

  const totalItemsCount = cart.reduce((s, i) => s + i.quantity, 0);
  const activeSectionTitle =
    selectedRail === 'all'
      ? 'Todo en carta'
      : selectedRail === 'orders'
        ? 'Comandas listas en cocina'
        : categories.find((c) => c.id === selectedRail)?.name || 'Carta';

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.phone || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
    );
  }, [customers, customerSearch]);

  return (
    <div className="space-y-5">
      {/* Breadcrumb + Encabezado estilo Register */}
      <div>
        <nav aria-label="Ruta" className="mb-1.5">
          <ol className="flex items-center gap-1.5 text-[13px] text-muted">
            <li>Operación</li>
            <li>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </li>
            <li className="font-medium text-fg">Facturación</li>
          </ol>
        </nav>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-[32px] font-bold leading-tight tracking-[-0.02em] text-fg">
              Facturación
            </h1>
            <p className="mt-0.5 text-[13.5px] text-muted">
              Ticket <span className="font-semibold text-fg">{editingSaleNumber || ticketCode}</span>
              {' · '}
              {isCashOpen ? `Caja #${currentCashOpening?.opening_number || 1}` : 'Caja cerrada'}
              {' · '}
              {profile?.full_name || 'Cajero'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowParkedDrawer(true)}
              className="inline-flex h-10 items-center gap-2 rounded-[11px] border border-line bg-surface px-3.5 text-[13px] font-semibold text-fg shadow-sm transition-colors hover:bg-surface-2"
            >
              <Pause className="h-3.5 w-3.5 text-muted" />
              <span>En espera</span>
              <span className="tnum inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-surface-2 px-1.5 text-[11.5px] font-bold text-fg">
                {parkedTickets.length}
              </span>
            </button>

            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder="Buscar platillo o #orden…"
              wrapperClassName="w-full sm:w-[235px]"
              className="h-10 rounded-[11px] border-line bg-surface text-[13.5px]"
            />

            {isCashOpen ? (
              <Button
                variant="outline"
                size="md"
                leftIcon={<Unlock className="h-4 w-4 text-ok" />}
                onClick={() => setShowCloseCashDrawer(true)}
                className="h-10 rounded-[11px]"
              >
                Cerrar caja
              </Button>
            ) : (
              <Button
                variant="pri"
                size="md"
                leftIcon={<Lock className="h-4 w-4" />}
                onClick={() => setShowOpenCashDrawer(true)}
                className="h-10 rounded-[11px]"
              >
                Abrir caja
              </Button>
            )}
          </div>
        </div>
      </div>

      {editSaleId && editingSaleNumber && (
        <div className="flex items-center justify-between rounded-[14px] border border-info/40 bg-info-soft/40 px-4 py-2.5 text-sm font-medium text-info">
          <span>Editando factura registrada: #{editingSaleNumber}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditSaleId(null);
              setEditingSaleNumber(null);
              setCart([]);
            }}
          >
            Cancelar edición
          </Button>
        </div>
      )}

      {/* Grid POS de 3 columnas */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* COLUMNA 1: Riel vertical de categorías + Resumen de caja hoy */}
        <aside className="rounded-[18px] border border-line bg-surface p-2.5 shadow-[0_1px_3px_rgba(16,24,40,0.03)] lg:col-span-2">
          <div className="hide-scrollbar flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
            {/* Todos */}
            <button
              type="button"
              onClick={() => setSelectedRail('all')}
              className={`flex shrink-0 items-center gap-2.5 rounded-[12px] p-2 text-left transition-colors lg:w-full ${
                selectedRail === 'all'
                  ? 'bg-[#F8EAE4] font-semibold text-[#9E3F1E] dark:bg-accent-soft dark:text-accent-strong'
                  : 'font-medium text-fg hover:bg-surface-2'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${
                  selectedRail === 'all'
                    ? 'bg-[#AF4722] text-white'
                    : 'bg-surface-2 text-fg'
                }`}
              >
                <LayoutGrid className="h-4 w-4" />
              </span>
              <span className="flex-1 truncate text-[13px]">Todos</span>
              <span className="tnum pr-1 text-[12px] opacity-80">{dishes.length}</span>
            </button>

            {/* Comandas listas */}
            <button
              type="button"
              onClick={() => setSelectedRail('orders')}
              className={`flex shrink-0 items-center gap-2.5 rounded-[12px] p-2 text-left transition-colors lg:w-full ${
                selectedRail === 'orders'
                  ? 'bg-[#F8EAE4] font-semibold text-[#9E3F1E] dark:bg-accent-soft dark:text-accent-strong'
                  : 'font-medium text-fg hover:bg-surface-2'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${
                  selectedRail === 'orders'
                    ? 'bg-[#AF4722] text-white'
                    : 'bg-surface-2 text-fg'
                }`}
              >
                <ClipboardList className="h-4 w-4" />
              </span>
              <span className="flex-1 truncate text-[13px]">Comandas</span>
              <span
                className={`tnum rounded-full px-1.5 py-0.5 text-[11.5px] font-semibold ${
                  finishedOrders.length > 0 && selectedRail !== 'orders'
                    ? 'bg-[#AF4722]/15 text-[#AF4722]'
                    : 'opacity-80'
                }`}
              >
                {finishedOrders.length}
              </span>
            </button>

            {/* Categorías dinámicas */}
            {categories.map((cat) => {
              const Icon = getDishIcon('', cat.name);
              const count = dishes.filter((d) => d.category_id === cat.id).length;
              const active = selectedRail === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedRail(cat.id)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-[12px] p-2 text-left transition-colors lg:w-full ${
                    active
                      ? 'bg-[#F8EAE4] font-semibold text-[#9E3F1E] dark:bg-accent-soft dark:text-accent-strong'
                      : 'font-medium text-fg hover:bg-surface-2'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${
                      active ? 'bg-[#AF4722] text-white' : 'bg-surface-2 text-fg'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="flex-1 truncate text-[13px]">{cat.name}</span>
                  <span className="tnum pr-1 text-[12px] opacity-75">{count}</span>
                </button>
              );
            })}
          </div>

          {/* Resumen inferior de Caja hoy */}
          <div className="mt-3 hidden rounded-[14px] border border-line/80 bg-surface-2/70 p-3.5 lg:block">
            <div className="text-[11.5px] text-muted">
              {isCashOpen ? `Caja #${currentCashOpening?.opening_number || 1} hoy` : 'Ventas de hoy'}
            </div>
            <div className="tnum mt-1 text-[13.5px] font-bold text-fg">
              {todayStats.count} {todayStats.count === 1 ? 'venta' : 'ventas'}
            </div>
            <div className="tnum mt-0.5 truncate font-display text-[17px] font-bold text-fg">
              {formatMoney(todayStats.total)}
            </div>
            <div className="mt-1 text-[11.5px] text-muted">{todayStats.lastLabel}</div>
          </div>
        </aside>

        {/* COLUMNA 2: Piso de Platillos / Comandas */}
        <section className="rounded-[18px] border border-line bg-surface p-5 shadow-[0_1px_3px_rgba(16,24,40,0.03)] lg:col-span-6">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[16px] font-bold text-fg">{activeSectionTitle}</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                {selectedRail === 'orders'
                  ? `${filteredFinishedOrders.length} comandas listas para facturar`
                  : `${filteredDishes.length} platillos · toca para agregar, la insignia muestra cuántos hay en el ticket`}
              </p>
            </div>

            {selectedRail !== 'orders' && (
              <select
                aria-label="Ordenar platillos"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="field h-9 w-auto rounded-[10px] py-0 pl-3 pr-8 text-[12.5px] font-medium"
              >
                <option value="popular">Más vendidos</option>
                <option value="name">Nombre (A-Z)</option>
                <option value="price_asc">Menor precio</option>
                <option value="price_desc">Mayor precio</option>
              </select>
            )}
          </div>

          {selectedRail !== 'orders' ? (
            filteredDishes.length === 0 ? (
              <EmptyState
                compact
                icon={<ShoppingBag className="h-6 w-6" />}
                title="No se encontraron platillos"
                description="Prueba con otro término de búsqueda o selecciona otra categoría."
              />
            ) : (
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3">
                {filteredDishes.map((dish) => {
                  const qty = cartQtyByDishId[dish.id] || 0;
                  const DishIcon = getDishIcon(dish.name, dish.categories?.name);

                  return (
                    <div
                      key={dish.id}
                      onClick={() => dish.is_active && addToCart(dish)}
                      className={`flex flex-col rounded-[16px] bg-surface p-2.5 transition-all ${
                        !dish.is_active
                          ? 'cursor-not-allowed border border-line opacity-75'
                          : qty > 0
                            ? 'cursor-pointer border-[1.5px] border-[#AF4722] shadow-[0_2px_10px_rgba(175,71,34,0.10)]'
                            : 'cursor-pointer border border-line hover:border-line-strong'
                      }`}
                    >
                      {/* Recuadro visual superior */}
                      <div className="relative mb-2.5 flex aspect-square w-full items-center justify-center overflow-hidden rounded-[12px] bg-[#EFECE6] dark:bg-surface-2">
                        <DishIcon className="h-10 w-10 stroke-[1.5] text-[#8B7969] dark:text-muted" />

                        {!dish.is_active && (
                          <span className="absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-[#991B1B] shadow-sm dark:bg-surface dark:text-bad">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#B91C1C]" />
                            Agotado
                          </span>
                        )}

                        {qty > 0 && (
                          <span className="tnum absolute right-2 top-2 flex h-6 min-w-[24px] items-center justify-center rounded-full bg-[#AF4722] px-1.5 text-[12px] font-bold text-white shadow-sm">
                            {qty}
                          </span>
                        )}
                      </div>

                      <div className="truncate text-[13.5px] font-semibold leading-snug text-fg" title={dish.name}>
                        {dish.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11.5px] text-muted">
                        {dish.categories?.name || 'Carta general'}
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-1.5 pt-0.5">
                        <span className="tnum font-display text-[14px] font-bold text-fg">
                          {formatMoney(dish.price)}
                        </span>

                        {qty === 0 ? (
                          <button
                            type="button"
                            disabled={!dish.is_active}
                            aria-label={`Agregar ${dish.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              addToCart(dish);
                            }}
                            className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-line bg-surface-2/60 text-fg transition-colors hover:bg-surface-2 disabled:opacity-40"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        ) : (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 rounded-[10px] border border-line bg-surface-2/80 p-0.5"
                          >
                            <button
                              type="button"
                              aria-label={`Disminuir ${dish.name}`}
                              onClick={() => updateQuantity(dish.id, qty - 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-[8px] text-fg hover:bg-surface"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="tnum min-w-[18px] text-center text-[12.5px] font-bold text-fg">
                              {qty}
                            </span>
                            <button
                              type="button"
                              aria-label={`Aumentar ${dish.name}`}
                              onClick={() => updateQuantity(dish.id, qty + 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-[#AF4722] text-white hover:opacity-90"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredFinishedOrders.length === 0 ? (
            <EmptyState
              compact
              icon={<CheckCircle2 className="h-7 w-7 text-ok" />}
              title="No hay comandas pendientes de cobro"
              description="Las órdenes que cocina marque como listas aparecerán aquí automáticamente."
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {filteredFinishedOrders.map((order) => {
                const orderTotal = order.items.reduce((sum, it) => sum + it.price * it.quantity, 0);
                const inTicket = cart.some((c) => c.sourceOrderId === order.id);
                return (
                  <div
                    key={order.id}
                    className={`flex flex-col justify-between rounded-[16px] border p-4 transition-all ${
                      inTicket ? 'border-[1.5px] border-[#AF4722] bg-[#F8EAE4]/25' : 'border-line bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <span className="font-mono text-sm font-bold text-fg">
                          #{shortOrder(order.order_number)}
                        </span>
                        <Tag tone={order.table_number ? 'accent' : 'warn'}>
                          {order.table_number ? `Mesa ${order.table_number}` : 'Llevar'}
                        </Tag>
                      </div>
                      <div className="mb-3 space-y-1 text-xs text-muted">
                        {order.items.slice(0, 3).map((it, idx) => (
                          <div key={idx} className="flex justify-between gap-2">
                            <span className="truncate">{it.quantity}× {it.name}</span>
                            <span className="tnum font-medium text-fg">{formatMoney(it.price * it.quantity)}</span>
                          </div>
                        ))}
                        {order.items.length > 3 && (
                          <div className="text-[11px] italic text-muted">+{order.items.length - 3} más</div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-line pt-3">
                      <div>
                        <span className="block text-[10.5px] font-medium text-muted">Total comanda</span>
                        <span className="tnum font-display text-base font-bold text-fg">
                          {formatMoney(orderTotal)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <IconButton
                          label="Vista previa"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPreviewOrder(order);
                            setShowOrderPreviewDrawer(true);
                          }}
                        >
                          <Eye className="h-4 w-4" />
                        </IconButton>
                        <button
                          type="button"
                          onClick={() => addOrderToCart(order)}
                          className="inline-flex h-8 items-center gap-1 rounded-[9px] bg-[#AF4722] px-3 text-xs font-semibold text-white hover:bg-[#963B1B]"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {inTicket ? 'En ticket' : 'Cobrar'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* COLUMNA 3: Ticket POS (Derecha) */}
        <aside className="sticky top-20 rounded-[18px] border border-line bg-surface p-5 shadow-[0_1px_3px_rgba(16,24,40,0.03)] lg:col-span-4">
          {/* Cabecera Ticket */}
          <div className="relative flex items-start justify-between">
            <div>
              <h2 className="text-[16px] font-bold text-fg">Ticket</h2>
              <p className="tnum text-[12px] text-muted">
                {editingSaleNumber || ticketCode} · {totalItemsCount} {totalItemsCount === 1 ? 'ítem' : 'ítems'}
              </p>
            </div>

            <button
              type="button"
              aria-label="Opciones del ticket"
              onClick={() => setShowTicketMenu((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface-2/50 text-muted hover:text-fg"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {showTicketMenu && (
              <div className="absolute right-0 top-10 z-20 w-52 rounded-[14px] border border-line bg-surface p-1.5 shadow-pop">
                <div className="px-2.5 py-1 text-[11px] font-semibold text-muted">Servicio</div>
                {(['mesa', 'llevar', 'delivery'] as ServiceType[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      setServiceType(st);
                      setShowTicketMenu(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] ${
                      serviceType === st ? 'bg-surface-2 font-semibold text-fg' : 'text-muted hover:bg-surface-2/60'
                    }`}
                  >
                    <span>{SERVICE_LABELS[st]}</span>
                    {serviceType === st && <Check className="h-3.5 w-3.5 text-[#AF4722]" />}
                  </button>
                ))}
                <div className="my-1 border-t border-line" />
                <button
                  type="button"
                  disabled={cart.length === 0}
                  onClick={() => {
                    setCart([]);
                    setAppliedDiscountRaw('');
                    setDiscountDraft('');
                    setShowTicketMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-bad hover:bg-bad-soft/50 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Vaciar ticket
                </button>
              </div>
            )}
          </div>

          {/* Selector de Cliente y Comprobante */}
          <button
            type="button"
            onClick={() => setShowCustomerDrawer(true)}
            className="mt-3.5 flex w-full items-center gap-3 rounded-[13px] border border-line bg-surface-2/40 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2/80"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F8EAE4] text-[#AF4722] dark:bg-accent-soft">
              <UserPlus className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold text-fg">
                {customerName || 'Agregar cliente'}
              </div>
              <div className="truncate text-[11.5px] text-muted">
                {customerRnc ? `RNC ${customerRnc}` : 'Consumidor final'} · {ecfType} · {SERVICE_LABELS[serviceType]}
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
          </button>

          {/* Ítems del Ticket */}
          <div className="custom-scrollbar mt-4 max-h-[300px] min-h-[180px] overflow-y-auto">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-surface-2 text-fg">
                  <ShoppingBag className="h-5 w-5" />
                </div>
                <p className="mt-3 text-[14px] font-semibold text-fg">Toca un platillo para empezar</p>
                <p className="mt-1 max-w-[230px] text-[12px] leading-relaxed text-muted">
                  O carga una comanda lista. Los tickets pausados quedan en En espera.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-line/70">
                {cart.map((item) => {
                  const ItemIcon = item.sourceOrderId ? Receipt : getDishIcon(item.name, item.categories?.name);
                  return (
                    <div key={item.id} className="flex items-start gap-3 py-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[#EFECE6] text-[#8B7969] dark:bg-surface-2 dark:text-muted">
                        <ItemIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-semibold leading-snug text-fg">
                          {item.name}
                        </p>
                        <p className="tnum mt-0.5 text-[12px] text-muted">
                          {formatMoney(item.price)}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="tnum text-[13.5px] font-bold text-fg">
                            {formatMoney(item.price * item.quantity)}
                          </span>
                          <button
                            type="button"
                            aria-label={`Quitar ${item.name}`}
                            onClick={() => removeFromCartWithUndo(item)}
                            className="text-muted hover:text-fg"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {!item.sourceOrderId && (
                          <div className="inline-flex items-center gap-1 rounded-[9px] border border-line bg-surface-2/60 p-0.5">
                            <button
                              type="button"
                              aria-label="Disminuir"
                              onClick={() => updateQuantity(item.id, item.quantity - 1)}
                              className="flex h-6 w-6 items-center justify-center rounded-[7px] text-fg hover:bg-surface"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="tnum min-w-[16px] text-center text-[12px] font-bold text-fg">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label="Aumentar"
                              onClick={() => updateQuantity(item.id, item.quantity + 1)}
                              className="flex h-6 w-6 items-center justify-center rounded-[7px] bg-[#AF4722] text-white hover:opacity-90"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Campo de Descuento */}
          <div className="mt-4 flex items-center gap-2">
            <div className="relative flex-1">
              <Percent className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={discountDraft}
                onChange={(e) => setDiscountDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setAppliedDiscountRaw(discountDraft.trim());
                  }
                }}
                placeholder="Descuento (10% o monto)"
                className="h-10 w-full rounded-[10px] border border-line bg-surface pl-8 pr-3 text-[13px] text-fg outline-none placeholder:text-muted focus:border-[#AF4722]"
              />
            </div>
            {appliedDiscountRaw ? (
              <button
                type="button"
                onClick={() => {
                  setAppliedDiscountRaw('');
                  setDiscountDraft('');
                }}
                className="h-10 rounded-[10px] border border-line bg-surface-2/60 px-3 text-[12.5px] font-semibold text-fg hover:bg-surface-2"
              >
                Quitar
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAppliedDiscountRaw(discountDraft.trim())}
                className="h-10 rounded-[10px] border border-line bg-surface-2/60 px-3.5 text-[12.5px] font-semibold text-fg hover:bg-surface-2"
              >
                Aplicar
              </button>
            )}
          </div>

          {/* Totales con separador punteado */}
          <div className="mt-4 space-y-1.5 border-t border-dashed border-line pt-3.5 text-[13px]">
            <div className="flex justify-between text-muted">
              <span>Subtotal</span>
              <span className="tnum font-medium text-fg">{formatMoney(ticketTotals.subtotal)}</span>
            </div>
            {ticketTotals.discount > 0 && (
              <div className="flex justify-between text-ok">
                <span>Descuento ({appliedDiscountRaw})</span>
                <span className="tnum font-medium">-{formatMoney(ticketTotals.discount)}</span>
              </div>
            )}
            <div className="flex justify-between text-muted">
              <span>ITBIS {taxPct}%</span>
              <span className="tnum font-medium text-fg">{formatMoney(ticketTotals.tax)}</span>
            </div>
            <div className="flex items-baseline justify-between pt-2 text-[15.5px] font-bold text-fg">
              <span>Total</span>
              <span className="tnum font-display text-[19px] font-extrabold text-fg">
                {formatMoney(ticketTotals.total)}
              </span>
            </div>
          </div>

          {/* Acciones inferiores: Pausar + Cobrar */}
          <div className="mt-4 flex items-center gap-2.5">
            <button
              type="button"
              disabled={cart.length === 0}
              onClick={handleParkCurrentTicket}
              title="Poner ticket en espera"
              aria-label="Poner ticket en espera"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[13px] border border-line bg-surface-2/70 text-fg transition-colors hover:bg-surface-2 disabled:opacity-40"
            >
              <Pause className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={cart.length === 0}
              onClick={openCheckoutModal}
              className="flex h-12 flex-1 items-center justify-between rounded-[13px] bg-[#AF4722] px-5 text-[14.5px] font-semibold text-white shadow-sm transition-colors hover:bg-[#963B1B] disabled:opacity-45"
            >
              <span className="tnum">Cobrar {formatMoney(ticketTotals.total)}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </aside>
      </div>

      {/* Barra flotante "Deshacer" al quitar un ítem */}
      {recentlyRemoved && (
        <div className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 rounded-[14px] bg-[#18191E] px-4 py-2.5 text-[13px] text-white shadow-xl">
          <span className="inline-flex items-center gap-2">
            <Check className="h-4 w-4 text-emerald-400" />
            <span>Eliminado: {recentlyRemoved.name}</span>
          </span>
          <button
            type="button"
            onClick={handleUndoRemove}
            className="rounded-[8px] bg-white/15 px-3 py-1 text-[12px] font-semibold text-white hover:bg-white/25"
          >
            Deshacer
          </button>
        </div>
      )}

      {/* ==================== MODAL CENTRADO: PROCESAR PAGO & RECIBO ==================== */}
      {showCheckoutModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={() => !processingCheckout && setShowCheckoutModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[92vh] w-full max-w-[780px] overflow-y-auto rounded-[24px] border border-line bg-surface p-6 shadow-2xl sm:p-7"
          >
            {/* Cabecera modal */}
            <div className="mb-5 flex items-center justify-between">
              <h2 className="font-display text-[20px] font-bold text-fg">Procesar pago</h2>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => !processingCheckout && setShowCheckoutModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {!completedSale ? (
              /* ---------- VISTA 1: CAPTURA DE PAGO ---------- */
              <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
                {/* Columna Izquierda: Resumen y 4 métodos 2x2 */}
                <div className="flex flex-col rounded-[18px] border border-line bg-surface-2/60 p-5 md:col-span-5">
                  <span className="text-[12.5px] text-muted">Monto a cobrar</span>
                  <div className="tnum mt-1 font-display text-[32px] font-extrabold leading-none text-fg">
                    {formatMoney(chargeTotals.total)}
                  </div>
                  <div className="mt-2 text-[12.5px] text-muted">
                    {itemsToCharge.reduce((s, i) => s + i.quantity, 0)}{' '}
                    {itemsToCharge.reduce((s, i) => s + i.quantity, 0) === 1 ? 'ítem' : 'ítems'}
                    {' · '}
                    {customerName || 'consumidor final'}
                  </div>

                  {/* Selector 2x2 */}
                  <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-[14px] border border-line bg-surface p-1.5">
                    {[
                      { id: 'card' as const, label: 'Tarjeta', icon: CreditCard },
                      { id: 'cash' as const, label: 'Efectivo', icon: Banknote },
                      { id: 'transaction' as const, label: 'Transferencia', icon: Smartphone },
                      { id: 'split' as const, label: 'Dividir', icon: Layers },
                    ].map((m) => {
                      const Icon = m.icon;
                      const active = paymentTab === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setPaymentTab(m.id);
                            setCardApproved(false);
                          }}
                          className={`flex h-10 items-center justify-center gap-1.5 rounded-[10px] px-2 text-[12.5px] transition-colors ${
                            active
                              ? 'bg-[#AF4722] font-semibold text-white shadow-sm'
                              : 'font-medium text-fg/80 hover:bg-surface-2'
                          }`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Líneas resumidas */}
                  <div className="custom-scrollbar mt-4 max-h-[180px] space-y-2 overflow-y-auto border-t border-dashed border-line pt-3.5 text-[12.5px]">
                    {buildInvoiceLineItems(itemsToCharge).map((line, idx) => (
                      <div key={idx} className="flex justify-between gap-2 text-fg/90">
                        <span className="truncate">
                          {line.quantity} × {line.name}
                        </span>
                        <span className="tnum shrink-0 font-medium text-fg">
                          {formatMoney(line.lineTotal)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Columna Derecha: Área interactiva según método */}
                <div className="flex flex-col justify-between md:col-span-7">
                  {paymentTab === 'card' && (
                    <div className="flex h-full flex-col items-center justify-between py-2">
                      <div className="relative my-3 flex h-48 w-48 items-center justify-center rounded-[34px] bg-[#1C1D21] shadow-lg">
                        {cardApproved && (
                          <div className="absolute -right-4 -top-3 h-12 w-[72px] rounded-[10px] bg-gradient-to-br from-[#C2542D] to-[#8C3415] p-2 shadow-md">
                            <span className="mt-1 block h-3 w-4 rounded-[3px] bg-[#E5C17B]" />
                          </div>
                        )}
                        <div
                          className={`flex h-32 w-32 flex-col items-center justify-center rounded-[22px] transition-colors ${
                            cardApproved ? 'bg-[#E7F3EC] text-[#14532D]' : 'bg-[#F4F1EA] text-[#111827]'
                          }`}
                        >
                          {cardApproved ? (
                            <>
                              <Check className="h-7 w-7 text-[#15803D]" />
                              <span className="mt-1 text-[14px] font-bold">Aprobado</span>
                              <span className="text-[11px] text-[#4B5563]">Tarjeta ·· POS</span>
                            </>
                          ) : (
                            <>
                              <Wifi className="h-6 w-6 rotate-90 text-[#AF4722]" />
                              <span className="tnum mt-1.5 text-[15px] font-bold">
                                {formatMoney(chargeTotals.total)}
                              </span>
                              <span className="mt-0.5 text-[11px] text-[#6B7280]">Terminal POS</span>
                            </>
                          )}
                        </div>
                      </div>

                      <p className="mt-2 text-center text-[13px] text-muted">
                        {cardApproved
                          ? 'Pago aprobado — generando comprobante.'
                          : 'Envía el monto a la terminal bancaria y confirma el pago del cliente.'}
                      </p>

                      <button
                        type="button"
                        disabled={processingCheckout}
                        onClick={() => executeCheckout('card')}
                        className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-[#AF4722] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#963B1B] disabled:opacity-60"
                      >
                        <Send className="h-4 w-4" />
                        <span>
                          {cardApproved
                            ? 'Aprobado'
                            : `Cobrar ${formatMoney(chargeTotals.total)} con tarjeta`}
                        </span>
                      </button>
                    </div>
                  )}

                  {paymentTab === 'cash' && (
                    <div className="flex h-full flex-col justify-between">
                      <div>
                        {/* 3 Montos rápidos */}
                        <div className="grid grid-cols-3 gap-2.5">
                          <button
                            type="button"
                            onClick={() => setMoneyReceived(chargeTotals.total.toFixed(2))}
                            className="h-10 rounded-[11px] border border-line bg-surface text-[13px] font-semibold text-fg hover:bg-surface-2"
                          >
                            Exacto
                          </button>
                          <button
                            type="button"
                            onClick={() => setMoneyReceived(String(quickCash1))}
                            className="tnum h-10 rounded-[11px] border border-line bg-surface text-[13px] font-semibold text-fg hover:bg-surface-2"
                          >
                            {formatMoney(quickCash1)}
                          </button>
                          <button
                            type="button"
                            onClick={() => setMoneyReceived(String(quickCash2))}
                            className="tnum h-10 rounded-[11px] border border-line bg-surface text-[13px] font-semibold text-fg hover:bg-surface-2"
                          >
                            {formatMoney(quickCash2)}
                          </button>
                        </div>

                        {/* Recibido y Cambio */}
                        <div className="mt-3 grid grid-cols-2 gap-3">
                          <div className="rounded-[14px] border border-line bg-surface-2/60 px-4 py-3">
                            <div className="text-[12px] text-muted">Recibido</div>
                            <div className="tnum mt-1 truncate font-display text-[22px] font-bold text-fg">
                              {formatMoney(tenderedAmount)}
                            </div>
                          </div>
                          <div className="rounded-[14px] border border-line bg-surface-2/60 px-4 py-3">
                            <div className="text-[12px] text-muted">Cambio a devolver</div>
                            <div
                              className={`tnum mt-1 truncate font-display text-[22px] font-bold ${
                                changeDue > 0 ? 'text-ok' : 'text-fg'
                              }`}
                            >
                              {formatMoney(changeDue)}
                            </div>
                          </div>
                        </div>

                        {/* Teclado numérico 4x3 */}
                        <div className="mt-3 grid grid-cols-3 gap-2">
                          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', 'BACK'].map((k) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => handleKeypadPress(k)}
                              className="flex h-11 items-center justify-center rounded-[11px] border border-line bg-surface text-[16px] font-semibold text-fg transition hover:bg-surface-2 active:scale-[0.98]"
                            >
                              {k === 'BACK' ? <Delete className="h-4.5 w-4.5" /> : k}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={processingCheckout || tenderedAmount < chargeTotals.total}
                        onClick={() => executeCheckout('cash')}
                        className="mt-3.5 flex h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-[#AF4722] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#963B1B] disabled:opacity-45"
                      >
                        <Banknote className="h-4 w-4" />
                        <span className="tnum">Recibir efectivo · {formatMoney(chargeTotals.total)}</span>
                      </button>
                    </div>
                  )}

                  {paymentTab === 'transaction' && (
                    <div className="flex h-full flex-col justify-between py-1">
                      <div>
                        <label className="mb-1.5 block text-[13px] font-semibold text-fg">
                          Referencia bancaria o banco (opcional)
                        </label>
                        <input
                          type="text"
                          value={transferRef}
                          onChange={(e) => setTransferRef(e.target.value)}
                          placeholder="Ej. Banco Popular · Ref. 0048291"
                          className="h-12 w-full rounded-[13px] border border-line bg-surface px-4 font-mono text-[14.5px] text-fg outline-none placeholder:text-muted focus:border-[#AF4722]"
                        />
                        <p className="mt-2 text-[12.5px] text-muted">
                          Verifica el comprobante de transferencia antes de emitir la factura final.
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={processingCheckout}
                        onClick={() => executeCheckout('transaction')}
                        className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-[#AF4722] text-[14.5px] font-semibold text-white transition-colors hover:bg-[#963B1B] disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span className="tnum">
                          Confirmar transferencia · {formatMoney(chargeTotals.total)}
                        </span>
                      </button>
                    </div>
                  )}

                  {paymentTab === 'split' && (
                    <div className="flex h-full flex-col justify-between space-y-4">
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setSplitMode('equal')}
                            className={`h-9 rounded-[10px] border text-[12.5px] font-semibold ${
                              splitMode === 'equal'
                                ? 'border-ink bg-ink text-ink-on'
                                : 'border-line bg-surface text-fg'
                            }`}
                          >
                            Partes iguales
                          </button>
                          <button
                            type="button"
                            onClick={() => setSplitMode('items')}
                            className={`h-9 rounded-[10px] border text-[12.5px] font-semibold ${
                              splitMode === 'items'
                                ? 'border-ink bg-ink text-ink-on'
                                : 'border-line bg-surface text-fg'
                            }`}
                          >
                            Separar ítems
                          </button>
                        </div>

                        {splitMode === 'equal' ? (
                          <div className="rounded-[14px] border border-line bg-surface-2/60 p-4">
                            <div className="flex items-center justify-between">
                              <span className="text-[13px] font-medium text-muted">Dividir entre:</span>
                              <div className="flex items-center gap-1.5">
                                {[2, 3, 4, 5].map((n) => (
                                  <button
                                    key={n}
                                    type="button"
                                    onClick={() => setSplitWays(n)}
                                    className={`h-8 w-8 rounded-[9px] border text-[13px] font-bold ${
                                      splitWays === n
                                        ? 'border-[#AF4722] bg-[#AF4722] text-white'
                                        : 'border-line bg-surface text-fg'
                                    }`}
                                  >
                                    {n}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="mt-3 flex items-baseline justify-between border-t border-line pt-3">
                              <span className="text-[13px] text-muted">Cada comensal paga</span>
                              <span className="tnum font-display text-[22px] font-bold text-fg">
                                {formatMoney(chargeTotals.total / splitWays)}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="custom-scrollbar max-h-[160px] space-y-1.5 overflow-y-auto rounded-[14px] border border-line bg-surface-2/40 p-2.5">
                            <p className="px-1 text-[11.5px] text-muted">
                              Marca los platos de esta factura; los no marcados quedarán en el ticket para el próximo pago:
                            </p>
                            {cart.map((item) => {
                              const checked = selectedSplitIds.has(item.id);
                              return (
                                <label
                                  key={item.id}
                                  className="flex cursor-pointer items-center justify-between rounded-[9px] bg-surface px-3 py-2 text-[12.5px]"
                                >
                                  <span className="flex items-center gap-2 truncate">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => {
                                        setSelectedSplitIds((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(item.id)) next.delete(item.id);
                                          else next.add(item.id);
                                          return next;
                                        });
                                      }}
                                    />
                                    <span className="truncate font-medium text-fg">
                                      {item.quantity}× {item.name}
                                    </span>
                                  </span>
                                  <span className="tnum font-semibold text-fg">
                                    {formatMoney(item.price * item.quantity)}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          <span className="text-[12px] text-muted">Medio:</span>
                          {(['card', 'cash', 'transaction'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setSplitMethod(m)}
                              className={`rounded-[8px] border px-2.5 py-1 text-[12px] font-medium ${
                                splitMethod === m
                                  ? 'border-ink bg-ink text-ink-on'
                                  : 'border-line bg-surface text-fg'
                              }`}
                            >
                              {PAYMENT_LABELS[m]}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={processingCheckout || itemsToCharge.length === 0}
                        onClick={() => {
                          if (splitMethod === 'cash' && tenderedAmount < chargeTotals.total) {
                            setMoneyReceived(chargeTotals.total.toFixed(2));
                          }
                          executeCheckout(splitMethod);
                        }}
                        className="flex h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-[#AF4722] text-[14.5px] font-semibold text-white hover:bg-[#963B1B] disabled:opacity-45"
                      >
                        <Layers className="h-4 w-4" />
                        <span className="tnum">
                          Cobrar {formatMoney(chargeTotals.total)} ({PAYMENT_LABELS[splitMethod]})
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* ---------- VISTA 2: VENTA COMPLETADA CON RECIBO VISUAL Y SELLO PAGADO ---------- */
              <div className="grid grid-cols-1 items-center gap-6 md:grid-cols-12">
                {/* Mitad izquierda: Papel de recibo realista */}
                <div className="md:col-span-6">
                  <div className="mx-auto max-w-[300px]">
                    <div className="h-2.5 w-full rounded-full bg-[#1C1D21]" />
                    <div className="relative -mt-1 border border-t-0 border-[#E5E7EB] bg-white px-5 py-6 text-[#111827] shadow-[0_10px_28px_rgba(16,24,40,0.08)]">
                      <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#1C1D21] text-white">
                        <Receipt className="h-4 w-4" />
                      </div>
                      <div className="mt-2.5 text-center text-[14.5px] font-bold">
                        {config?.restaurant_name || 'Kitch One'}
                      </div>
                      {config?.address && (
                        <div className="mt-0.5 text-center text-[11px] text-[#6B7280]">
                          {config.address}
                        </div>
                      )}
                      <div className="mt-0.5 text-center text-[11px] text-[#6B7280]">
                        {completedSale.date.toLocaleDateString('es-DO')} · {formatClock(completedSale.date.toISOString())}
                      </div>
                      {completedSale.encf && (
                        <div className="mt-1 text-center font-mono text-[11px] font-semibold text-[#111827]">
                          e-NCF: {completedSale.encf}
                        </div>
                      )}

                      <div className="my-3 border-t border-dotted border-[#D1D5DB]" />

                      <div className="space-y-1.5 text-[12px]">
                        {completedSale.items.map((it, i) => (
                          <div key={i} className="flex justify-between gap-2">
                            <span className="truncate">{it.quantity} × {it.name}</span>
                            <span className="tnum shrink-0 font-medium">{formatMoney(it.lineTotal)}</span>
                          </div>
                        ))}
                      </div>

                      <div className="my-3 border-t border-dotted border-[#D1D5DB]" />

                      <div className="space-y-1 text-[12px]">
                        <div className="flex justify-between text-[#6B7280]">
                          <span>Subtotal</span>
                          <span className="tnum text-[#111827]">{formatMoney(completedSale.subtotal)}</span>
                        </div>
                        <div className="flex justify-between text-[#6B7280]">
                          <span>ITBIS {completedSale.taxRatePercent}%</span>
                          <span className="tnum text-[#111827]">{formatMoney(completedSale.tax)}</span>
                        </div>
                        <div className="flex justify-between pt-1 text-[14px] font-bold text-[#111827]">
                          <span>Total</span>
                          <span className="tnum">{formatMoney(completedSale.total)}</span>
                        </div>
                        <div className="flex justify-between pt-1 text-[11.5px] text-[#6B7280]">
                          <span>{PAYMENT_LABELS[completedSale.paymentMethod]}</span>
                          <span className="tnum text-[#111827]">{formatMoney(completedSale.moneyReceived)}</span>
                        </div>
                        {completedSale.change > 0 && (
                          <div className="flex justify-between text-[11.5px] text-[#6B7280]">
                            <span>Cambio</span>
                            <span className="tnum text-[#111827]">{formatMoney(completedSale.change)}</span>
                          </div>
                        )}
                      </div>

                      <div className="my-3 border-t border-dotted border-[#D1D5DB]" />

                      <div className="text-center text-[10.5px] text-[#6B7280]">
                        <div>Atendido por {profile?.full_name || 'Caja'} · #{completedSale.saleNumber}</div>
                        <div className="mt-0.5">
                          {config?.purchase_message || '¡Gracias por su preferencia!'}
                        </div>
                      </div>

                      {/* Sello inclinado PAGADO */}
                      <div className="pointer-events-none absolute bottom-14 right-4 -rotate-12 rounded-[8px] border-2 border-[#B33A3A] bg-white/80 px-2.5 py-0.5 font-display text-[15px] font-extrabold tracking-widest text-[#B33A3A]">
                        PAGADO
                      </div>

                      {/* Código de barras decorativo */}
                      <div className="mt-4 flex h-7 items-stretch justify-center gap-[2px] opacity-85" aria-hidden>
                        {[2, 1, 3, 1, 2, 1, 1, 3, 2, 1, 2, 3, 1, 1, 2, 2, 1, 3, 1, 2, 1, 2, 3, 1, 2].map((w, idx) => (
                          <span
                            key={idx}
                            style={{ width: `${w}px` }}
                            className="bg-[#111827]"
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Mitad derecha: Confirmación y botones */}
                <div className="md:col-span-6">
                  <div className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-ok-soft text-ok">
                    <Check className="h-6 w-6" />
                  </div>
                  <h3 className="mt-4 font-display text-[26px] font-bold leading-tight text-fg">
                    Venta completada
                  </h3>
                  <p className="mt-1 text-[13.5px] text-muted">
                    #{completedSale.saleNumber} · {formatMoney(completedSale.total)} en{' '}
                    {(PAYMENT_LABELS[completedSale.paymentMethod] || completedSale.paymentMethod).toLowerCase()}.
                  </p>

                  {completedSale.encf && (
                    <div className="mt-3 inline-flex items-center gap-2 rounded-full bg-ok-soft px-3 py-1 text-[12px] font-semibold text-ok">
                      <span>e-CF {completedSale.encf}</span>
                      <span>·</span>
                      <span className="capitalize">{completedSale.ecfStatus || 'pendiente'}</span>
                    </div>
                  )}

                  {completedSale.remainingInTicket > 0 && (
                    <div className="mt-3 rounded-[11px] border border-line bg-surface-2/60 px-3 py-2 text-[12.5px] text-fg">
                      Quedan <strong>{completedSale.remainingInTicket}</strong> ítems pendientes en el ticket para el siguiente comensal.
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handlePrintCompletedReceipt}
                    className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-[13px] bg-[#AF4722] text-[14.5px] font-semibold text-white shadow-sm transition-colors hover:bg-[#963B1B]"
                  >
                    <Printer className="h-4.5 w-4.5" />
                    <span>Imprimir recibo</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCompletedSale(null);
                      setShowCheckoutModal(false);
                    }}
                    className="mt-3 w-full py-2 text-center text-[13.5px] font-semibold text-fg hover:underline"
                  >
                    {completedSale.remainingInTicket > 0
                      ? 'Continuar con ítems restantes'
                      : 'Sin recibo · siguiente venta'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- DRAWER: CLIENTE Y COMPROBANTE ---------------- */}
      <Drawer
        open={showCustomerDrawer}
        onClose={() => setShowCustomerDrawer(false)}
        title="Cliente y Comprobante"
        eyebrow="Datos del Ticket"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setCustomerName('');
                setCustomerRnc('');
                setEcfType('E32');
              }}
            >
              Limpiar
            </Button>
            <Button variant="pri" onClick={() => setShowCustomerDrawer(false)}>
              Aplicar al ticket
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          <div>
            <label className="field-label">Tipo de comprobante fiscal (DGII)</label>
            <select
              value={ecfType}
              onChange={(e) => setEcfType(e.target.value as EcfType)}
              className="field"
            >
              <option value="E32">Consumo (E32)</option>
              <option value="E31">Crédito Fiscal (E31)</option>
              <option value="E44">Regímenes Especiales (E44)</option>
              <option value="E45">Gubernamental (E45)</option>
            </select>
          </div>

          <div>
            <label className="field-label">Tipo de servicio</label>
            <div className="grid grid-cols-3 gap-2">
              {(['mesa', 'llevar', 'delivery'] as ServiceType[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setServiceType(st)}
                  className={`h-9 rounded-[10px] border text-[13px] font-semibold ${
                    serviceType === st
                      ? 'border-ink bg-ink text-ink-on'
                      : 'border-line bg-surface text-fg hover:bg-surface-2'
                  }`}
                >
                  {SERVICE_LABELS[st]}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label">Nombre / Razón social</label>
              <input
                type="text"
                placeholder="Consumidor Final"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="field"
              />
            </div>
            <div>
              <label className="field-label">RNC / Cédula</label>
              <input
                type="text"
                placeholder="Ej. 131123456"
                value={customerRnc}
                onChange={(e) => setCustomerRnc(e.target.value)}
                className="field"
              />
            </div>
          </div>

          {customers.length > 0 && (
            <div className="space-y-2 border-t border-line pt-4">
              <label className="field-label">Seleccionar cliente registrado</label>
              <SearchInput
                value={customerSearch}
                onChange={setCustomerSearch}
                placeholder="Buscar cliente por nombre o teléfono…"
              />
              <div className="custom-scrollbar max-h-56 divide-y divide-line overflow-y-auto rounded-[12px] border border-line">
                {filteredCustomers.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setCustomerName(c.name);
                      setShowCustomerDrawer(false);
                    }}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-left hover:bg-surface-2/60"
                  >
                    <div>
                      <div className="text-[13.5px] font-semibold text-fg">{c.name}</div>
                      <div className="text-[12px] text-muted">{c.phone || c.email || 'Cliente frecuente'}</div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </Drawer>

      {/* ---------------- DRAWER: TICKETS EN ESPERA (PARKED) ---------------- */}
      <Drawer
        open={showParkedDrawer}
        onClose={() => setShowParkedDrawer(false)}
        title="Tickets en espera"
        eyebrow="Caja"
        description="Retoma cualquier ticket pausado o descártalo."
      >
        {parkedTickets.length === 0 ? (
          <EmptyState
            compact
            icon={<Pause className="h-6 w-6" />}
            title="No hay tickets en espera"
            description="Usa el botón de pausa junto a Cobrar para guardar un ticket temporalmente."
          />
        ) : (
          <div className="space-y-3">
            {parkedTickets.map((p) => {
              const pTotals = computeTotalsForItems(p.cart, p.discountInput);
              return (
                <div
                  key={p.id}
                  className="rounded-[14px] border border-line bg-surface p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-sm font-bold text-fg">{p.code}</div>
                      <div className="text-xs text-muted">
                        {p.customerName || 'Consumidor final'} · {p.cart.reduce((s, i) => s + i.quantity, 0)} ítems · {formatClock(p.createdAt)}
                      </div>
                    </div>
                    <div className="tnum font-display text-base font-bold text-fg">
                      {formatMoney(pTotals.total)}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setParkedTickets((prev) => prev.filter((x) => x.id !== p.id))}
                    >
                      Descartar
                    </Button>
                    <Button
                      size="sm"
                      variant="pri"
                      onClick={() => handleResumeParkedTicket(p)}
                    >
                      Retomar ticket
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Drawer>

      {/* ---------------- DRAWER DE APERTURA DE CAJA ---------------- */}
      <Drawer
        open={showOpenCashDrawer}
        onClose={() => setShowOpenCashDrawer(false)}
        title="Apertura de Caja"
        eyebrow="Control de Turno"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowOpenCashDrawer(false)}>
              Cancelar
            </Button>
            <Button variant="pri" onClick={handleOpenCash}>
              Confirmar Apertura
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="field-label">Monto Inicial en Efectivo (Fondo de Caja)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={openingAmount}
              onChange={(e) => setOpeningAmount(e.target.value)}
              className="field text-lg font-bold"
              required
            />
          </div>

          <div>
            <label className="field-label">Notas de Apertura (Opcional)</label>
            <textarea
              className="field"
              rows={3}
              placeholder="Detalles sobre el fondo, billetes o turno..."
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
            />
          </div>
        </div>
      </Drawer>

      {/* ---------------- DRAWER DE CIERRE DE CAJA ---------------- */}
      <Drawer
        open={showCloseCashDrawer}
        onClose={() => setShowCloseCashDrawer(false)}
        title="Cierre de Caja y Arqueo"
        eyebrow="Fin de Turno"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowCloseCashDrawer(false)}>
              Cancelar
            </Button>
            <Button variant="pri" onClick={handleCloseCash}>
              Confirmar Cierre de Caja
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          <div className="space-y-2 rounded-card border border-line bg-surface-2/40 p-4 text-sm">
            <DetailRow label="Número de apertura">
              <span className="font-mono font-bold">{currentCashOpening?.opening_number || '---'}</span>
            </DetailRow>
            <DetailRow label="Monto inicial de apertura">
              {formatMoney(currentCashOpening?.opening_amount || 0)}
            </DetailRow>
            <DetailRow label="Hora de apertura">
              {currentCashOpening?.opened_at ? formatClock(currentCashOpening.opened_at) : '---'}
            </DetailRow>
          </div>

          <div>
            <label className="field-label">Observaciones del Cierre</label>
            <textarea
              className="field"
              rows={3}
              placeholder="Novedades del turno, diferencias o conteo físico de efectivo..."
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
            />
          </div>

          <div className="flex items-start gap-2 rounded-card border border-warn/40 bg-warn-soft/40 p-3 text-xs font-medium text-warn">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Al cerrar la caja se calculará automáticamente el desglose de ventas por método de pago y quedará asentado en el historial.
            </span>
          </div>
        </div>
      </Drawer>

      {/* ---------------- DRAWER DE VISTA PREVIA DE ORDEN ---------------- */}
      <Drawer
        open={showOrderPreviewDrawer && Boolean(previewOrder)}
        onClose={() => setShowOrderPreviewDrawer(false)}
        title={previewOrder ? `Orden #${shortOrder(previewOrder.order_number)}` : ''}
        eyebrow={previewOrder?.table_number ? `Mesa ${previewOrder.table_number}` : 'Llevar'}
        footer={
          previewOrder && (
            <div className="flex w-full items-center justify-between">
              <Button variant="ghost" onClick={() => setShowOrderPreviewDrawer(false)}>
                Cerrar
              </Button>
              <Button
                variant="pri"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  addOrderToCart(previewOrder);
                  setShowOrderPreviewDrawer(false);
                }}
              >
                Agregar al Ticket
              </Button>
            </div>
          )
        }
      >
        {previewOrder && (
          <div className="space-y-4">
            <div className="divide-y divide-line rounded-card border border-line bg-surface">
              {previewOrder.items.map((it, idx) => (
                <div key={idx} className="flex justify-between p-3 text-sm">
                  <div>
                    <span className="mr-2 font-bold text-fg">{it.quantity}×</span>
                    <span className="font-medium text-fg">{it.name}</span>
                  </div>
                  <span className="tnum font-bold text-fg">{formatMoney(it.price * it.quantity)}</span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between rounded-card border border-line bg-surface-2/40 p-4">
              <span className="font-bold text-fg">Total de la Comanda</span>
              <span className="font-display text-xl font-bold text-[#AF4722]">
                {formatMoney(previewOrder.items.reduce((s, it) => s + it.price * it.quantity, 0))}
              </span>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
