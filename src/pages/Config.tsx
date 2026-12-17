import { useEffect, useState } from 'react';
import { ChevronRight, Eye } from 'lucide-react';
import { useConfig } from '../contexts/ConfigContext';
import { useToast } from '../components/ui/Toast';
import { Button, Drawer, Switch } from '../components/ui';
import { supabase } from '../lib/supabase';
import { generateInvoicePDF } from '../lib/invoice';

type ConfigTab = 'profile' | 'taxes' | 'invoice' | 'social';

const TABS: Array<{ id: ConfigTab; label: string }> = [
  { id: 'profile', label: 'Perfil' },
  { id: 'taxes', label: 'Impuestos y moneda' },
  { id: 'invoice', label: 'Diseño de factura' },
  { id: 'social', label: 'Redes sociales' },
];

const PAPER_LABELS: Record<string, string> = {
  'ticket-80': 'Ticket 80mm',
  'ticket-58': 'Ticket 58mm',
  a4: 'Hoja A4',
  letter: 'Carta (Letter)',
};

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'KO';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

const INPUT_CLASS =
  'h-11 w-full rounded-[11px] border border-line bg-surface px-3.5 text-[14px] text-fg outline-none transition-colors placeholder:text-muted focus:border-ink focus:ring-2 focus:ring-ink/10';

const TEXTAREA_CLASS =
  'w-full rounded-[11px] border border-line bg-surface px-3.5 py-2.5 text-[14px] text-fg outline-none transition-colors placeholder:text-muted focus:border-ink focus:ring-2 focus:ring-ink/10 resize-none';

const LABEL_CLASS = 'mb-1.5 block text-[13px] font-semibold text-fg';

export default function Config() {
  const { config, updateConfig, loading, formatMoney } = useConfig();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<ConfigTab>('profile');
  const [saving, setSaving] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [showPreviewDrawer, setShowPreviewDrawer] = useState(false);

  const [monthlyStats, setMonthlyStats] = useState({
    salesCount: 0,
    avgTicket: 0,
    activeDishes: 0,
  });

  const [formData, setFormData] = useState({
    restaurant_name: '',
    tax_percentage: '',
    address: '',
    phone: '',
    currency: 'DOP',
    social_instagram: '',
    social_facebook: '',
    social_twitter: '',
    purchase_message: '',
    invoice_footer: '',
    invoice_paper_size: 'a4',
    invoice_font_size: '10',
    invoice_font_family: 'helvetica',
    invoice_primary_color: '#dc5519',
    invoice_show_social: true,
    invoice_show_customer: true,
    business_id: '',
    invoice_template: 'modern',
    invoice_show_qr: true,
  });

  useEffect(() => {
    if (config) {
      setFormData({
        restaurant_name: config.restaurant_name || '',
        tax_percentage: config.tax_percentage?.toString() || '',
        address: config.address || '',
        phone: config.phone || '',
        currency: config.currency || 'DOP',
        social_instagram: config.social_instagram || '',
        social_facebook: config.social_facebook || '',
        social_twitter: config.social_twitter || '',
        purchase_message: config.purchase_message || '',
        invoice_footer: config.invoice_footer || '',
        invoice_paper_size: config.invoice_paper_size || 'a4',
        invoice_font_size: config.invoice_font_size?.toString() || '10',
        invoice_font_family: config.invoice_font_family || 'helvetica',
        invoice_primary_color: config.invoice_primary_color || '#dc5519',
        invoice_show_social: config.invoice_show_social ?? true,
        invoice_show_customer: config.invoice_show_customer ?? true,
        business_id: config.business_id || '',
        invoice_template: config.invoice_template || 'modern',
        invoice_show_qr: config.invoice_show_qr ?? true,
      });
    }
  }, [config]);

  useEffect(() => {
    let alive = true;
    const loadMonthlyStats = async () => {
      try {
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

        const [salesRes, dishesRes] = await Promise.all([
          supabase.from('sales').select('id, total').gte('created_at', startOfMonth),
          supabase.from('dishes').select('id', { count: 'exact', head: true }).eq('is_active', true),
        ]);

        if (!alive) return;

        const salesRows = (!salesRes.error && salesRes.data ? salesRes.data : []) as Array<{
          id: string;
          total: number;
        }>;
        const salesCount = salesRows.length;
        const totalSum = salesRows.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
        const avgTicket = salesCount > 0 ? totalSum / salesCount : 0;
        const activeDishes = !dishesRes.error && typeof dishesRes.count === 'number' ? dishesRes.count : 0;

        setMonthlyStats({ salesCount, avgTicket, activeDishes });
      } catch {
        // Silencioso: no bloquear Configuración si falla el resumen
      }
    };

    loadMonthlyStats();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handlePreview = async () => {
    try {
      const previewData = {
        saleNumber: 'FAC-000001',
        customerName: 'Cliente de Prueba',
        subtotal: 1000,
        tax: 180,
        taxRatePercent: parseFloat(formData.tax_percentage) || 18,
        total: 1180,
        items: [
          { name: 'Mofongo Clásico de Chicharrón', quantity: 2, price: 350, lineTotal: 700 },
          { name: 'Jugo Natural de Chinola', quantity: 2, price: 150, lineTotal: 300 },
        ],
        date: new Date(),
        paymentMethod: 'cash',
        paymentMethodLabel: 'Efectivo',
        moneyReceived: 1500,
        change: 320,
        restaurantName: formData.restaurant_name || 'Kitch One',
        address: formData.address,
        phone: formData.phone,
        currency: formData.currency,
        invoiceFooter: formData.invoice_footer,
        purchaseMessage: formData.purchase_message,
        socialInstagram: formData.social_instagram,
        socialFacebook: formData.social_facebook,
        socialTwitter: formData.social_twitter,
        paperSize: formData.invoice_paper_size,
        fontSize: parseInt(formData.invoice_font_size) || 10,
        fontFamily: formData.invoice_font_family,
        primaryColor: formData.invoice_primary_color,
        showSocial: formData.invoice_show_social,
        showCustomer: formData.invoice_show_customer,
        businessId: formData.business_id,
        template: formData.invoice_template,
        showQr: formData.invoice_show_qr,
      };

      const blob = await generateInvoicePDF(previewData);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const url = URL.createObjectURL(blob);
      setPreviewUrl(url);
      setShowPreviewDrawer(true);
    } catch (err: any) {
      toast({ title: 'Error al generar vista previa', message: err.message, tone: 'bad' });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      await updateConfig({
        restaurant_name: formData.restaurant_name.trim(),
        tax_percentage: parseFloat(formData.tax_percentage) || 0,
        address: formData.address?.trim() || null,
        phone: formData.phone?.trim() || null,
        currency: formData.currency,
        social_instagram: formData.social_instagram?.trim() || null,
        social_facebook: formData.social_facebook?.trim() || null,
        social_twitter: formData.social_twitter?.trim() || null,
        purchase_message: formData.purchase_message?.trim() || null,
        invoice_footer: formData.invoice_footer?.trim() || null,
        invoice_paper_size: formData.invoice_paper_size,
        invoice_font_size: parseInt(formData.invoice_font_size) || 10,
        invoice_font_family: formData.invoice_font_family,
        invoice_primary_color: formData.invoice_primary_color,
        invoice_show_social: formData.invoice_show_social,
        invoice_show_customer: formData.invoice_show_customer,
        business_id: formData.business_id?.trim() || null,
        invoice_template: formData.invoice_template,
        invoice_show_qr: formData.invoice_show_qr,
      });

      toast({
        title: 'Configuración actualizada',
        message: 'Los ajustes se aplican inmediatamente a órdenes y facturación.',
        tone: 'ok',
      });
    } catch (error: any) {
      toast({ title: 'Error al guardar', message: error.message, tone: 'bad' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-muted">
        Cargando configuración...
      </div>
    );
  }

  const activeTabLabel = TABS.find((t) => t.id === activeTab)?.label ?? 'Perfil';
  const monthName = new Intl.DateTimeFormat('es-DO', { month: 'long' }).format(new Date());
  const paperLabel = PAPER_LABELS[formData.invoice_paper_size] || formData.invoice_paper_size;

  return (
    <div className="space-y-6">
      {/* Breadcrumb dinámico de 3 niveles + Encabezado limpio */}
      <div>
        <nav aria-label="Ruta" className="mb-2">
          <ol className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
            <li>Cuenta</li>
            <li>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </li>
            <li>Configuración</li>
            <li>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </li>
            <li className="font-medium text-fg">{activeTabLabel}</li>
          </ol>
        </nav>

        <h1 className="font-display text-[32px] font-bold leading-tight tracking-[-0.02em] text-fg">
          Configuración
        </h1>
        <p className="mt-1 text-[14px] text-muted">
          Perfil del restaurante, impuestos, diseño de comprobantes y canales de contacto.
        </p>
      </div>

      {/* Pestañas subrayadas horizontales */}
      <div
        role="tablist"
        aria-label="Secciones de configuración"
        className="hide-scrollbar flex gap-6 overflow-x-auto border-b border-line"
      >
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`-mb-px whitespace-nowrap border-b-2 pb-3 pt-1 text-[13.5px] transition-colors ${
                active
                  ? 'border-ink font-semibold text-fg'
                  : 'border-transparent font-medium text-muted hover:text-fg'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Composición asimétrica de 2 columnas */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Columna Izquierda: Tarjeta blanca principal */}
        <form
          onSubmit={handleSubmit}
          className="rounded-[18px] border border-line bg-surface p-6 shadow-[0_1px_3px_rgba(16,24,40,0.03)] sm:p-7 lg:col-span-7"
        >
          {activeTab === 'profile' && (
            <div>
              <h2 className="text-[16px] font-bold text-fg">Perfil del restaurante</h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Cómo aparece tu negocio en facturas, tickets y reportes
              </p>

              {/* Avatar circular grande + Identidad */}
              <div className="mb-6 mt-5 flex items-center gap-4">
                <div
                  className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-line/80 bg-surface-2 font-display text-[20px] font-bold text-fg"
                  aria-hidden
                >
                  {getInitials(formData.restaurant_name || 'Kitch One')}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[17px] font-bold leading-snug text-fg">
                    {formData.restaurant_name || 'Mi Restaurante'}
                  </div>
                  <div className="mt-0.5 truncate text-[13px] text-muted">
                    {formData.business_id ? `RNC ${formData.business_id}` : 'Sin RNC registrado'} · Moneda {formData.currency}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLASS}>Nombre del restaurante</label>
                  <input
                    type="text"
                    required
                    value={formData.restaurant_name}
                    onChange={(e) => setFormData({ ...formData, restaurant_name: e.target.value })}
                    placeholder="Ej. Kitch One Restaurant"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>RNC / Identificación fiscal</label>
                  <input
                    type="text"
                    value={formData.business_id}
                    onChange={(e) => setFormData({ ...formData, business_id: e.target.value })}
                    placeholder="Ej. 1-31-12345-6"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>Teléfono</label>
                  <input
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="809-555-0199"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>Dirección</label>
                  <input
                    type="text"
                    value={formData.address}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    placeholder="Av. Winston Churchill #105, Santo Domingo"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div className="mt-4">
                <label className={LABEL_CLASS}>Firma o mensaje de agradecimiento</label>
                <input
                  type="text"
                  value={formData.purchase_message}
                  onChange={(e) => setFormData({ ...formData, purchase_message: e.target.value })}
                  placeholder="— Gracias por su visita, Kitch One"
                  className={INPUT_CLASS}
                />
                <p className="mt-2 text-[12.5px] text-muted">
                  Se añade al pie de cada factura y ticket impreso para tus clientes.
                </p>
              </div>

              <div className="mt-7 flex justify-end">
                <Button type="submit" variant="pri" loading={saving}>
                  Guardar perfil
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'taxes' && (
            <div>
              <h2 className="text-[16px] font-bold text-fg">Parámetros fiscales y moneda</h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Moneda operativa, tasa de ITBIS por defecto y notas legales del comprobante
              </p>

              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLASS}>Moneda base</label>
                  <select
                    value={formData.currency}
                    onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                    className={INPUT_CLASS}
                  >
                    <option value="DOP">Peso Dominicano (DOP)</option>
                    <option value="USD">Dólar Estadounidense (USD)</option>
                    <option value="EUR">Euro (EUR)</option>
                  </select>
                </div>

                <div>
                  <label className={LABEL_CLASS}>Impuesto por defecto (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    required
                    value={formData.tax_percentage}
                    onChange={(e) => setFormData({ ...formData, tax_percentage: e.target.value })}
                    placeholder="18"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div className="mt-4">
                <label className={LABEL_CLASS}>Pie legal de factura</label>
                <textarea
                  rows={2}
                  value={formData.invoice_footer}
                  onChange={(e) => setFormData({ ...formData, invoice_footer: e.target.value })}
                  placeholder="No se aceptan devoluciones en platillos ya servidos."
                  className={TEXTAREA_CLASS}
                />
                <p className="mt-2 text-[12.5px] text-muted">
                  Texto legal o política de devoluciones visible al final del comprobante.
                </p>
              </div>

              <div className="mt-7 flex justify-end">
                <Button type="submit" variant="pri" loading={saving}>
                  Guardar impuestos
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'invoice' && (
            <div>
              <h2 className="text-[16px] font-bold text-fg">Diseño de facturas y tickets</h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Plantilla gráfica, formato de papel térmico o A4 y bloques visibles
              </p>

              <div className="mt-5">
                <label className={LABEL_CLASS}>Plantilla de diseño</label>
                <div className="grid grid-cols-3 gap-2.5">
                  {(['modern', 'classic', 'minimalist'] as const).map((t) => {
                    const active = formData.invoice_template === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setFormData({ ...formData, invoice_template: t })}
                        className={`h-10 rounded-[11px] border text-[13px] font-semibold transition-colors ${
                          active
                            ? 'border-ink bg-ink text-ink-on'
                            : 'border-line bg-surface text-fg hover:bg-surface-2'
                        }`}
                      >
                        {t === 'modern' ? 'Moderna' : t === 'classic' ? 'Clásica' : 'Minimalista'}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLASS}>Tamaño de papel</label>
                  <select
                    value={formData.invoice_paper_size}
                    onChange={(e) => setFormData({ ...formData, invoice_paper_size: e.target.value })}
                    className={INPUT_CLASS}
                  >
                    <option value="ticket-80">Ticket Térmico 80mm</option>
                    <option value="ticket-58">Ticket Térmico 58mm</option>
                    <option value="a4">Hoja A4</option>
                    <option value="letter">Carta (Letter)</option>
                  </select>
                </div>

                <div>
                  <label className={LABEL_CLASS}>Tipografía</label>
                  <select
                    value={formData.invoice_font_family}
                    onChange={(e) => setFormData({ ...formData, invoice_font_family: e.target.value })}
                    className={INPUT_CLASS}
                  >
                    <option value="helvetica">Helvetica (Limpia)</option>
                    <option value="courier">Courier (Ticket Mono)</option>
                    <option value="times">Times New Roman</option>
                  </select>
                </div>

                <div>
                  <label className={LABEL_CLASS}>Tamaño de fuente (pt)</label>
                  <input
                    type="number"
                    min="8"
                    max="14"
                    value={formData.invoice_font_size}
                    onChange={(e) => setFormData({ ...formData, invoice_font_size: e.target.value })}
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>Color de acento</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={formData.invoice_primary_color}
                      onChange={(e) =>
                        setFormData({ ...formData, invoice_primary_color: e.target.value })
                      }
                      className="h-11 w-12 shrink-0 cursor-pointer rounded-[11px] border border-line bg-surface p-1"
                    />
                    <input
                      type="text"
                      value={formData.invoice_primary_color}
                      onChange={(e) =>
                        setFormData({ ...formData, invoice_primary_color: e.target.value })
                      }
                      className={`${INPUT_CLASS} font-mono text-xs uppercase`}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-5 space-y-2.5">
                <div className="flex items-center justify-between rounded-[12px] border border-line bg-surface-2/50 px-4 py-3">
                  <div>
                    <span className="block text-[13px] font-medium text-fg">Mostrar datos del cliente</span>
                    <span className="block text-[12px] text-muted">
                      Incluye el nombre y RNC del comensal en el encabezado del comprobante.
                    </span>
                  </div>
                  <Switch
                    checked={formData.invoice_show_customer}
                    onChange={(checked) => setFormData({ ...formData, invoice_show_customer: checked })}
                    label="Mostrar datos del cliente"
                  />
                </div>

                <div className="flex items-center justify-between rounded-[12px] border border-line bg-surface-2/50 px-4 py-3">
                  <div>
                    <span className="block text-[13px] font-medium text-fg">Mostrar redes sociales</span>
                    <span className="block text-[12px] text-muted">
                      Imprime tus perfiles configurados al pie del ticket.
                    </span>
                  </div>
                  <Switch
                    checked={formData.invoice_show_social}
                    onChange={(checked) => setFormData({ ...formData, invoice_show_social: checked })}
                    label="Mostrar redes sociales"
                  />
                </div>

                <div className="flex items-center justify-between rounded-[12px] border border-line bg-surface-2/50 px-4 py-3">
                  <div>
                    <span className="block text-[13px] font-medium text-fg">Mostrar código QR</span>
                    <span className="block text-[12px] text-muted">
                      Agrega el bloque de código QR para verificación y timbre fiscal.
                    </span>
                  </div>
                  <Switch
                    checked={formData.invoice_show_qr}
                    onChange={(checked) => setFormData({ ...formData, invoice_show_qr: checked })}
                    label="Mostrar código QR"
                  />
                </div>
              </div>

              <div className="mt-7 flex flex-wrap items-center justify-end gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  leftIcon={<Eye className="h-4 w-4" />}
                  onClick={handlePreview}
                >
                  Vista previa
                </Button>
                <Button type="submit" variant="pri" loading={saving}>
                  Guardar diseño
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'social' && (
            <div>
              <h2 className="text-[16px] font-bold text-fg">Canales y redes sociales</h2>
              <p className="mt-0.5 text-[13px] text-muted">
                Perfiles públicos impresos en el comprobante cuando la opción está activa
              </p>

              <div className="mt-5 space-y-4">
                <div>
                  <label className={LABEL_CLASS}>Instagram</label>
                  <input
                    type="text"
                    value={formData.social_instagram}
                    onChange={(e) => setFormData({ ...formData, social_instagram: e.target.value })}
                    placeholder="@mirestaurante"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>Facebook</label>
                  <input
                    type="text"
                    value={formData.social_facebook}
                    onChange={(e) => setFormData({ ...formData, social_facebook: e.target.value })}
                    placeholder="facebook.com/mirestaurante"
                    className={INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className={LABEL_CLASS}>Twitter / X</label>
                  <input
                    type="text"
                    value={formData.social_twitter}
                    onChange={(e) => setFormData({ ...formData, social_twitter: e.target.value })}
                    placeholder="@mirestaurante"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div className="mt-7 flex justify-end">
                <Button type="submit" variant="pri" loading={saving}>
                  Guardar redes
                </Button>
              </div>
            </div>
          )}
        </form>

        {/* Columna Derecha: Panel gris suave "Tu mes" */}
        <aside className="rounded-[18px] border border-line/80 bg-surface-2/85 p-6 dark:bg-surface lg:col-span-5">
          <h2 className="text-[16px] font-bold text-fg">Tu mes</h2>
          <p className="mt-0.5 text-[13px] capitalize text-muted">{monthName} hasta hoy</p>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="rounded-[13px] border border-line/70 bg-surface px-3.5 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.02)] dark:bg-surface-2">
              <div className="truncate text-[12px] font-medium text-muted">Facturas</div>
              <div className="tnum mt-1.5 font-display text-[20px] font-bold leading-tight text-fg">
                {monthlyStats.salesCount}
              </div>
            </div>

            <div className="rounded-[13px] border border-line/70 bg-surface px-3.5 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.02)] dark:bg-surface-2">
              <div className="truncate text-[12px] font-medium text-muted">Ticket prom.</div>
              <div
                className="tnum mt-1.5 truncate font-display text-[17px] font-bold leading-tight text-fg sm:text-[18px]"
                title={formatMoney(monthlyStats.avgTicket)}
              >
                {formatMoney(monthlyStats.avgTicket)}
              </div>
            </div>

            <div className="rounded-[13px] border border-line/70 bg-surface px-3.5 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.02)] dark:bg-surface-2">
              <div className="truncate text-[12px] font-medium text-muted">En carta</div>
              <div className="tnum mt-1.5 font-display text-[20px] font-bold leading-tight text-fg">
                {monthlyStats.activeDishes}
              </div>
            </div>
          </div>

          <p className="mt-4 text-[12.5px] leading-relaxed text-muted">
            Tu operación factura actualmente en {formData.currency} con una tasa base del{' '}
            {formData.tax_percentage || 0}% e impresión en formato {paperLabel}. Mantén el perfil y
            el RNC actualizados para que cada ticket y reporte fiscal conserve validez.
          </p>

          <button
            type="button"
            onClick={handlePreview}
            className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-fg hover:underline"
          >
            <Eye className="h-3.5 w-3.5" />
            Probar vista previa de factura
          </button>
        </aside>
      </div>

      {/* Drawer: Vista Previa del Ticket PDF */}
      <Drawer
        open={showPreviewDrawer}
        onClose={() => setShowPreviewDrawer(false)}
        title="Vista Previa de Factura"
        description="Representación exacta del PDF según la configuración actual"
        size="lg"
        footer={
          <div className="flex w-full items-center justify-between">
            <span className="text-xs text-muted">
              Plantilla: {formData.invoice_template} · Papel: {formData.invoice_paper_size}
            </span>
            <Button variant="pri" onClick={() => setShowPreviewDrawer(false)}>
              Listo
            </Button>
          </div>
        }
      >
        {previewUrl ? (
          <div className="h-[600px] w-full overflow-hidden rounded-xl border border-line bg-surface-2">
            <iframe
              src={previewUrl}
              className="h-full w-full"
              title="Vista previa de factura"
            />
          </div>
        ) : (
          <div className="py-24 text-center text-sm text-muted">
            Generando vista previa...
          </div>
        )}
      </Drawer>
    </div>
  );
}
