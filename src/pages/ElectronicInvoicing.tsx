import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  FileCode,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Unlock,
  XCircle,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../components/ui/Toast';
import {
  checkEcfStatus,
  emitCreditNoteE34,
  getEcfSequences,
  getFiscalProfile,
  transmitEcfDocument,
} from '../lib/ecf/service';
import {
  CreditNoteModificationCode,
  DgiiStatus,
  ECF_TYPE_LABELS,
  EcfDocumentRecord,
  EcfSequence,
  EcfType,
  FiscalProfile,
  MODIFICATION_CODE_LABELS,
} from '../lib/ecf/types';
import { validateRncOrCedula } from '../lib/ecf/validators';

type TabKey = 'documents' | 'sequences' | 'profile' | 'reports';

const STATUS_BADGE: Record<DgiiStatus, { label: string; className: string }> = {
  pendiente: { label: 'Pendiente', className: 'bg-amber-500/15 text-amber-400 border-amber-500/30' },
  en_proceso: { label: 'En proceso', className: 'bg-sky-500/15 text-sky-400 border-sky-500/30' },
  aceptado: { label: 'Aceptado', className: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' },
  aceptado_condicional: { label: 'Aceptado Cond.', className: 'bg-teal-500/15 text-teal-400 border-teal-500/30' },
  rechazado: { label: 'Rechazado', className: 'bg-rose-500/15 text-rose-400 border-rose-500/30' },
};

export default function ElectronicInvoicing() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<TabKey>('documents');
  const [loading, setLoading] = useState(true);

  const [profile, setProfile] = useState<FiscalProfile | null>(null);
  const [sequences, setSequences] = useState<EcfSequence[]>([]);
  const [documents, setDocuments] = useState<EcfDocumentRecord[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<EcfDocumentRecord | null>(null);

  // Filtros
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');

  // Formulario perfil
  const [profileForm, setProfileForm] = useState<Partial<FiscalProfile>>({
    rnc: '',
    razon_social: '',
    nombre_comercial: '',
    direccion_fiscal: '',
    ambiente: 'certificacion',
    dgii_status: 'pendiente',
    enabled_types: ['E31', 'E32', 'E34'],
    tax_inclusive_prices: true,
    legal_tip_rate: 0.1,
    auto_transmit: true,
  });

  // Formulario secuencia
  const [seqForm, setSeqForm] = useState({
    ecf_type: 'E32' as EcfType,
    range_start: 1,
    range_end: 1000,
    expiration_date: new Date(new Date().setFullYear(new Date().getFullYear() + 1)).toISOString().split('T')[0],
    authorization_number: '',
  });

  // Modal E34
  const [creditNoteTarget, setCreditNoteTarget] = useState<EcfDocumentRecord | null>(null);
  const [creditNoteItems, setCreditNoteItems] = useState<any[]>([]);
  const [creditQuantities, setCreditQuantities] = useState<Record<string, number>>({});
  const [modCode, setModCode] = useState<CreditNoteModificationCode>(1);

  // Periodos fiscales
  const [periods, setPeriods] = useState<any[]>([]);
  const [transmittingIds, setTransmittingIds] = useState<Record<string, boolean>>({});

  const loadAll = async () => {
    setLoading(true);
    try {
      const prof = await getFiscalProfile();
      setProfile(prof);
      if (prof) {
        setProfileForm(prof);
        const seqs = await getEcfSequences(prof.id);
        setSequences(seqs);
      }

      const { data: docs } = await supabase
        .from('ecf_documents')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);
      setDocuments((docs || []) as EcfDocumentRecord[]);

      const { data: perData } = await supabase
        .from('fiscal_periods')
        .select('*')
        .order('period_year', { ascending: false })
        .order('period_month', { ascending: false });
      setPeriods(perData || []);
    } catch (err) {
      toast({
        title: 'Error cargando facturación electrónica',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const rncCheck = validateRncOrCedula(profileForm.rnc || '');
    if (!rncCheck.valid) {
      toast({ title: 'RNC inválido', description: rncCheck.error, tone: 'error' });
      return;
    }

    try {
      if (profile?.id) {
        const { error } = await supabase
          .from('fiscal_profiles')
          .update({
            rnc: rncCheck.clean,
            razon_social: profileForm.razon_social,
            nombre_comercial: profileForm.nombre_comercial || null,
            direccion_fiscal: profileForm.direccion_fiscal,
            ambiente: profileForm.ambiente,
            dgii_status: profileForm.dgii_status,
            enabled_types: profileForm.enabled_types,
            tax_inclusive_prices: profileForm.tax_inclusive_prices,
            legal_tip_rate: Number(profileForm.legal_tip_rate ?? 0.1),
            provider_endpoint: profileForm.provider_endpoint || null,
            auto_transmit: profileForm.auto_transmit,
            updated_at: new Date().toISOString(),
          })
          .eq('id', profile.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('fiscal_profiles').insert({
          rnc: rncCheck.clean,
          razon_social: profileForm.razon_social,
          nombre_comercial: profileForm.nombre_comercial || null,
          direccion_fiscal: profileForm.direccion_fiscal,
          ambiente: profileForm.ambiente || 'certificacion',
          dgii_status: profileForm.dgii_status || 'pendiente',
          enabled_types: profileForm.enabled_types || ['E31', 'E32', 'E34'],
          tax_inclusive_prices: profileForm.tax_inclusive_prices ?? true,
          legal_tip_rate: Number(profileForm.legal_tip_rate ?? 0.1),
          provider_endpoint: profileForm.provider_endpoint || null,
          auto_transmit: profileForm.auto_transmit ?? true,
        });
        if (error) throw error;
      }
      toast({ title: 'Perfil fiscal guardado', tone: 'success' });
      loadAll();
    } catch (err) {
      toast({
        title: 'Error guardando perfil',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    }
  };

  const handleCreateSequence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) {
      toast({ title: 'Configure primero el perfil fiscal', tone: 'warn' });
      return;
    }
    try {
      const { error } = await supabase.from('ecf_sequences').insert({
        fiscal_profile_id: profile.id,
        ecf_type: seqForm.ecf_type,
        range_start: Number(seqForm.range_start),
        range_end: Number(seqForm.range_end),
        current_number: 0,
        expiration_date: seqForm.expiration_date,
        authorization_number: seqForm.authorization_number || null,
        status: 'activo',
      });
      if (error) throw error;
      toast({ title: `Secuencia ${seqForm.ecf_type} creada`, tone: 'success' });
      loadAll();
    } catch (err) {
      toast({
        title: 'Error creando secuencia',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    }
  };

  const handleTransmit = async (docId: string) => {
    setTransmittingIds((prev) => ({ ...prev, [docId]: true }));
    try {
      await transmitEcfDocument(docId);
      toast({ title: 'Transmisión procesada', tone: 'success' });
      await loadAll();
    } catch (err) {
      toast({
        title: 'Error en transmisión',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    } finally {
      setTransmittingIds((prev) => ({ ...prev, [docId]: false }));
    }
  };

  const handleCheckStatus = async (docId: string) => {
    setTransmittingIds((prev) => ({ ...prev, [docId]: true }));
    try {
      await checkEcfStatus(docId);
      toast({ title: 'Estado actualizado desde DGII', tone: 'success' });
      await loadAll();
    } catch (err) {
      toast({
        title: 'Error consultando estado',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    } finally {
      setTransmittingIds((prev) => ({ ...prev, [docId]: false }));
    }
  };

  const handleBatchTransmit = async () => {
    const pending = documents.filter((d) => d.dgii_status === 'pendiente');
    if (!pending.length) {
      toast({ title: 'No hay comprobantes pendientes', tone: 'info' });
      return;
    }
    for (const doc of pending) {
      await handleTransmit(doc.id);
    }
  };

  const handleDownloadXml = (doc: EcfDocumentRecord) => {
    const xmlContent = doc.xml_signed || doc.xml_unsigned;
    const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.encf}.xml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openCreditNoteModal = async (doc: EcfDocumentRecord) => {
    const { data } = await supabase
      .from('ecf_items')
      .select('*')
      .eq('ecf_document_id', doc.id)
      .order('line_number', { ascending: true });
    setCreditNoteItems(data || []);
    const initialQty: Record<string, number> = {};
    (data || []).forEach((it: any) => {
      const avail = Math.max(0, Number(it.quantity) - Number(it.credited_quantity || 0));
      initialQty[it.id] = avail;
    });
    setCreditQuantities(initialQty);
    setCreditNoteTarget(doc);
  };

  const handleEmitCreditNote = async () => {
    if (!creditNoteTarget) return;
    try {
      const itemsToCredit = Object.entries(creditQuantities)
        .filter(([, qty]) => qty > 0)
        .map(([ecfItemId, quantity]) => ({ ecfItemId, quantity }));

      const newDoc = await emitCreditNoteE34({
        referencedEcfId: creditNoteTarget.id,
        modificationCode: modCode,
        itemsToCredit,
        idempotencyKey: `e34-${creditNoteTarget.id}-${Date.now()}`,
        createdBy: user?.id,
      });

      toast({ title: `Nota de Crédito ${newDoc.encf} generada`, tone: 'success' });
      setCreditNoteTarget(null);
      loadAll();
    } catch (err) {
      toast({
        title: 'Error emitiendo Nota de Crédito',
        description: err instanceof Error ? err.message : 'Error desconocido',
        tone: 'error',
      });
    }
  };

  const handleTogglePeriod = async (year: number, month: number, currentStatus?: string) => {
    const nextStatus = currentStatus === 'cerrado' ? 'abierto' : 'cerrado';
    const { error } = await supabase.from('fiscal_periods').upsert(
      {
        period_year: year,
        period_month: month,
        status: nextStatus,
        ...(nextStatus === 'cerrado'
          ? { closed_at: new Date().toISOString(), closed_by: user?.id }
          : { reopened_at: new Date().toISOString(), reopened_by: user?.id }),
      },
      { onConflict: 'period_year,period_month' }
    );
    if (error) {
      toast({ title: 'Error actualizando periodo', description: error.message, tone: 'error' });
    } else {
      toast({ title: `Periodo ${month}/${year} ${nextStatus}`, tone: 'success' });
      loadAll();
    }
  };

  const filteredDocs = documents.filter((d) => {
    if (filterType !== 'ALL' && d.ecf_type !== filterType) return false;
    if (filterStatus !== 'ALL' && d.dgii_status !== filterStatus) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        d.encf.toLowerCase().includes(q) ||
        (d.buyer_name || '').toLowerCase().includes(q) ||
        (d.buyer_rnc || '').includes(q)
      );
    }
    return true;
  });

  const totalItbisFacturado = documents
    .filter((d) => d.ecf_type !== 'E34' && d.dgii_status !== 'rechazado')
    .reduce((acc, d) => acc + d.itbis_total_cents, 0);

  const totalItbisE34Deducible = documents
    .filter((d) => d.ecf_type === 'E34' && d.credit_note_indicator === 0 && d.dgii_status !== 'rechazado')
    .reduce((acc, d) => acc + d.itbis_total_cents, 0);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentPeriod = periods.find((p) => p.period_year === currentYear && p.period_month === currentMonth);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink">Facturación Electrónica (e-CF DGII)</h1>
          <p className="text-sm text-muted">
            Emisión, secuencias autorizadas, transmisión segura, notas de crédito E34 y reportes 606/607.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleBatchTransmit}
            className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
          >
            <Send className="h-4 w-4" />
            Enviar lote pendiente
          </button>
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink hover:bg-bg"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b border-line">
        {[
          { key: 'documents', label: 'Bandeja e-CF' },
          { key: 'sequences', label: 'Secuencias (e-NCF)' },
          { key: 'profile', label: 'Perfil Fiscal Emisor' },
          { key: 'reports', label: 'Reportes y Cierres' },
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key as TabKey)}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              activeTab === t.key
                ? 'border-accent text-accent'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Bandeja e-CF */}
      {activeTab === 'documents' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por e-NCF, RNC o cliente..."
                className="w-full rounded-lg border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink"
              />
            </div>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">Todos los tipos</option>
              {Object.entries(ECF_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">Todos los estados</option>
              <option value="pendiente">Pendiente</option>
              <option value="en_proceso">En proceso</option>
              <option value="aceptado">Aceptado</option>
              <option value="aceptado_condicional">Aceptado Condicional</option>
              <option value="rechazado">Rechazado</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-bg/50 text-xs uppercase text-muted">
                <tr>
                  <th className="px-4 py-3">e-NCF</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Cliente / RNC</th>
                  <th className="px-4 py-3">Fecha</th>
                  <th className="px-4 py-3 text-right">ITBIS</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Estado DGII</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredDocs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-muted">
                      No hay comprobantes electrónicos registrados.
                    </td>
                  </tr>
                ) : (
                  filteredDocs.map((doc) => {
                    const badge = STATUS_BADGE[doc.dgii_status];
                    return (
                      <tr key={doc.id} className="hover:bg-bg/40">
                        <td className="px-4 py-3 font-mono font-medium text-ink">{doc.encf}</td>
                        <td className="px-4 py-3 text-muted">{doc.ecf_type}</td>
                        <td className="px-4 py-3">
                          <div className="text-ink">{doc.buyer_name || 'Consumidor Final'}</div>
                          {doc.buyer_rnc && <div className="text-xs text-muted">{doc.buyer_rnc}</div>}
                        </td>
                        <td className="px-4 py-3 text-muted">
                          {new Date(doc.issue_date).toLocaleDateString('es-DO')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          RD$ {(doc.itbis_total_cents / 100).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-medium text-ink">
                          RD$ {(doc.total_cents / 100).toFixed(2)}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {(doc.dgii_status === 'pendiente' || doc.dgii_status === 'rechazado') && (
                              <button
                                onClick={() => handleTransmit(doc.id)}
                                disabled={transmittingIds[doc.id]}
                                title="Transmitir a DGII"
                                className="rounded p-1.5 text-accent hover:bg-accent/10"
                              >
                                <Send className="h-4 w-4" />
                              </button>
                            )}
                            {doc.dgii_status === 'en_proceso' && doc.track_id && (
                              <button
                                onClick={() => handleCheckStatus(doc.id)}
                                disabled={transmittingIds[doc.id]}
                                title="Consultar Track ID"
                                className="rounded p-1.5 text-sky-400 hover:bg-sky-500/10"
                              >
                                <RefreshCw className="h-4 w-4" />
                              </button>
                            )}
                            <button
                              onClick={() => handleDownloadXml(doc)}
                              title="Descargar XML"
                              className="rounded p-1.5 text-muted hover:text-ink"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => setSelectedDoc(doc)}
                              title="Ver detalle XML/QR"
                              className="rounded p-1.5 text-muted hover:text-ink"
                            >
                              <FileCode className="h-4 w-4" />
                            </button>
                            {doc.ecf_type !== 'E34' && (
                              <button
                                onClick={() => openCreditNoteModal(doc)}
                                title="Emitir Nota de Crédito (E34)"
                                className="rounded p-1.5 text-amber-400 hover:bg-amber-500/10"
                              >
                                <FileText className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Secuencias */}
      {activeTab === 'sequences' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <form onSubmit={handleCreateSequence} className="space-y-4 rounded-xl border border-line bg-surface p-5">
            <h2 className="text-lg font-semibold text-ink">Nueva Secuencia e-NCF</h2>
            <div>
              <label className="mb-1 block text-xs text-muted">Tipo de Comprobante</label>
              <select
                value={seqForm.ecf_type}
                onChange={(e) => setSeqForm({ ...seqForm, ecf_type: e.target.value as EcfType })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              >
                {Object.entries(ECF_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted">Desde</label>
                <input
                  type="number"
                  min={1}
                  value={seqForm.range_start}
                  onChange={(e) => setSeqForm({ ...seqForm, range_start: Number(e.target.value) })}
                  className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted">Hasta</label>
                <input
                  type="number"
                  min={1}
                  value={seqForm.range_end}
                  onChange={(e) => setSeqForm({ ...seqForm, range_end: Number(e.target.value) })}
                  className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                  required
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Fecha de vencimiento</label>
              <input
                type="date"
                value={seqForm.expiration_date}
                onChange={(e) => setSeqForm({ ...seqForm, expiration_date: e.target.value })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                required
              />
            </div>
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
            >
              <Plus className="h-4 w-4" />
              Registrar Secuencia
            </button>
          </form>

          <div className="lg:col-span-2 overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-bg/50 text-xs uppercase text-muted">
                <tr>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Rango</th>
                  <th className="px-4 py-3">Actual</th>
                  <th className="px-4 py-3">Vence</th>
                  <th className="px-4 py-3">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sequences.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium text-ink">{s.ecf_type}</td>
                    <td className="px-4 py-3 font-mono text-muted">
                      {s.range_start} - {s.range_end}
                    </td>
                    <td className="px-4 py-3 font-mono text-ink">{s.current_number}</td>
                    <td className="px-4 py-3 text-muted">{s.expiration_date}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-bg px-2.5 py-0.5 text-xs font-medium capitalize text-ink">
                        {s.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Perfil Fiscal */}
      {activeTab === 'profile' && (
        <form onSubmit={handleSaveProfile} className="max-w-2xl space-y-4 rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center gap-2 text-lg font-semibold text-ink">
            <ShieldCheck className="h-5 w-5 text-accent" />
            Perfil Fiscal del Emisor (DGII)
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-muted">RNC Emisor (9 u 11 dígitos)</label>
              <input
                value={profileForm.rnc || ''}
                onChange={(e) => setProfileForm({ ...profileForm, rnc: e.target.value })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Razón Social</label>
              <input
                value={profileForm.razon_social || ''}
                onChange={(e) => setProfileForm({ ...profileForm, razon_social: e.target.value })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Nombre Comercial</label>
              <input
                value={profileForm.nombre_comercial || ''}
                onChange={(e) => setProfileForm({ ...profileForm, nombre_comercial: e.target.value })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Dirección Fiscal</label>
              <input
                value={profileForm.direccion_fiscal || ''}
                onChange={(e) => setProfileForm({ ...profileForm, direccion_fiscal: e.target.value })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Ambiente DGII</label>
              <select
                value={profileForm.ambiente || 'certificacion'}
                onChange={(e) => setProfileForm({ ...profileForm, ambiente: e.target.value as any })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              >
                <option value="certificacion">Certificación (Pruebas)</option>
                <option value="produccion">Producción</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Estado ante DGII</label>
              <select
                value={profileForm.dgii_status || 'pendiente'}
                onChange={(e) => setProfileForm({ ...profileForm, dgii_status: e.target.value as any })}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              >
                <option value="pendiente">Pendiente</option>
                <option value="en_proceso">En Proceso</option>
                <option value="habilitado">Habilitado</option>
                <option value="suspendido">Suspendido</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap gap-6 pt-2">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={profileForm.tax_inclusive_prices ?? true}
                onChange={(e) => setProfileForm({ ...profileForm, tax_inclusive_prices: e.target.checked })}
              />
              Precios con impuestos incluidos
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={profileForm.auto_transmit ?? true}
                onChange={(e) => setProfileForm({ ...profileForm, auto_transmit: e.target.checked })}
              />
              Transmitir automáticamente al cobrar
            </label>
          </div>
          <button
            type="submit"
            className="rounded-lg bg-accent px-5 py-2 text-sm font-medium text-white hover:opacity-90"
          >
            Guardar Perfil Fiscal
          </button>
        </form>
      )}

      {/* TAB 4: Reportes y Cierres */}
      {activeTab === 'reports' && (
        <div className="grid gap-6 md:grid-cols-3">
          <div className="rounded-xl border border-line bg-surface p-5">
            <div className="text-xs text-muted">ITBIS Facturado</div>
            <div className="mt-1 text-2xl font-bold text-ink">
              RD$ {(totalItbisFacturado / 100).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-5">
            <div className="text-xs text-muted">Ajustes E34 (&le; 30 días)</div>
            <div className="mt-1 text-2xl font-bold text-amber-400">
              - RD$ {(totalItbisE34Deducible / 100).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-5 flex items-center justify-between">
            <div>
              <div className="text-xs text-muted">Periodo Actual ({currentMonth}/{currentYear})</div>
              <div className="mt-1 text-lg font-semibold capitalize text-ink">
                {currentPeriod?.status || 'abierto'}
              </div>
            </div>
            <button
              onClick={() => handleTogglePeriod(currentYear, currentMonth, currentPeriod?.status)}
              className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm text-ink hover:bg-bg"
            >
              {currentPeriod?.status === 'cerrado' ? (
                <>
                  <Unlock className="h-4 w-4" /> Reabrir
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" /> Cerrar mes
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Modal Detalle XML/QR */}
      {selectedDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-line bg-surface p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">Detalle {selectedDoc.encf}</h3>
              <button onClick={() => setSelectedDoc(null)} className="text-muted hover:text-ink">
                <XCircle className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <span className="text-muted">Estado:</span>{' '}
                <span className="font-medium text-ink">{selectedDoc.dgii_status}</span>
              </div>
              <div>
                <span className="text-muted">Track ID:</span>{' '}
                <span className="font-mono text-ink">{selectedDoc.track_id || 'N/A'}</span>
              </div>
              <div>
                <span className="text-muted">Código Seguridad:</span>{' '}
                <span className="font-mono text-ink">{selectedDoc.security_code || 'Pendiente de firma'}</span>
              </div>
              <div>
                <span className="text-muted">Formato:</span>{' '}
                <span className="text-ink">{selectedDoc.is_rfce ? 'RFCE (Resumen)' : 'ECF Completo'}</span>
              </div>
            </div>
            {selectedDoc.qr_url && (
              <div className="rounded-lg bg-bg p-3 text-xs break-all text-accent">
                QR Oficial: {selectedDoc.qr_url}
              </div>
            )}
            <pre className="max-h-72 overflow-auto rounded-lg bg-bg p-3 text-xs text-muted">
              {selectedDoc.xml_signed || selectedDoc.xml_unsigned}
            </pre>
          </div>
        </div>
      )}

      {/* Modal Nota de Crédito E34 */}
      {creditNoteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl border border-line bg-surface p-6 space-y-4">
            <h3 className="text-lg font-bold text-ink">
              Emitir Nota de Crédito (E34) para {creditNoteTarget.encf}
            </h3>
            <div>
              <label className="mb-1 block text-xs text-muted">Código de Modificación DGII</label>
              <select
                value={modCode}
                onChange={(e) => setModCode(Number(e.target.value) as CreditNoteModificationCode)}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink"
              >
                {Object.entries(MODIFICATION_CODE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {creditNoteItems.map((it) => {
                const avail = Math.max(0, Number(it.quantity) - Number(it.credited_quantity || 0));
                return (
                  <div key={it.id} className="flex items-center justify-between gap-3 rounded-lg border border-line p-2 text-sm">
                    <div>
                      <div className="font-medium text-ink">{it.item_name}</div>
                      <div className="text-xs text-muted">Disponible: {avail}</div>
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={avail}
                      step="0.01"
                      value={creditQuantities[it.id] ?? 0}
                      onChange={(e) =>
                        setCreditQuantities({ ...creditQuantities, [it.id]: Number(e.target.value) })
                      }
                      className="w-24 rounded border border-line bg-bg px-2 py-1 text-right text-ink"
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setCreditNoteTarget(null)}
                className="rounded-lg border border-line px-4 py-2 text-sm text-ink"
              >
                Cancelar
              </button>
              <button
                onClick={handleEmitCreditNote}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
              >
                Generar E34
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
