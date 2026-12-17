import { supabase } from '../supabase';
import { calculateFiscalTotals } from './fiscalEngine';
import {
  CreditNoteModificationCode,
  EcfDocumentRecord,
  EcfSequence,
  EcfType,
  FiscalLineInput,
  FiscalProfile,
  ServiceType,
} from './types';
import { calculateCreditNoteIndicator, validatePreEmission } from './validators';
import { buildEcfXml } from './xmlGenerator';

export async function getFiscalProfile(): Promise<FiscalProfile | null> {
  const { data, error } = await supabase
    .from('fiscal_profiles')
    .select('*')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as FiscalProfile | null;
}

export async function getEcfSequences(fiscalProfileId: string): Promise<EcfSequence[]> {
  const { data, error } = await supabase
    .from('ecf_sequences')
    .select('*')
    .eq('fiscal_profile_id', fiscalProfileId)
    .order('ecf_type', { ascending: true })
    .order('range_start', { ascending: true });
  if (error) throw error;
  return (data || []) as EcfSequence[];
}

export interface EmitEcfParams {
  saleId?: string | null;
  ecfType: EcfType;
  serviceType: ServiceType;
  buyerRnc?: string | null;
  buyerName?: string | null;
  buyerEmail?: string | null;
  lines: FiscalLineInput[];
  idempotencyKey: string;
  globalDiscountAmount?: number;
  globalSurchargeAmount?: number;
  createdBy?: string | null;
}

export async function emitEcfDocument(params: EmitEcfParams): Promise<{
  document: EcfDocumentRecord;
  transmitted: boolean;
  transmitError?: string;
}> {
  // 1. Verificar idempotencia primero
  const { data: existing } = await supabase
    .from('ecf_documents')
    .select('*')
    .eq('idempotency_key', params.idempotencyKey)
    .maybeSingle();

  if (existing) {
    return { document: existing as EcfDocumentRecord, transmitted: existing.dgii_status !== 'pendiente' };
  }

  // 2. Obtener perfil fiscal
  const profile = await getFiscalProfile();
  const calculation = calculateFiscalTotals({
    lines: params.lines,
    taxInclusivePrices: profile?.tax_inclusive_prices ?? true,
    serviceType: params.serviceType,
    legalTipRate: profile?.legal_tip_rate ?? 0.1,
    globalDiscountAmount: params.globalDiscountAmount,
    globalSurchargeAmount: params.globalSurchargeAmount,
  });

  // 3. Validación fiscal previa
  const validation = validatePreEmission({
    profile,
    ecfType: params.ecfType,
    buyerRnc: params.buyerRnc,
    buyerName: params.buyerName,
    lines: params.lines,
    calculation,
    idempotencyKey: params.idempotencyKey,
  });

  if (!validation.valid || !profile) {
    throw new Error(validation.errors.join(' '));
  }

  // 4. Reserva atómica de e-NCF
  const { data: seqData, error: seqError } = await supabase.rpc('reserve_ecf_sequence', {
    p_fiscal_profile_id: profile.id,
    p_ecf_type: params.ecfType,
  });

  if (seqError || !seqData || !seqData[0]) {
    throw new Error(seqError?.message || `No se pudo reservar secuencia para ${params.ecfType}`);
  }

  const reserved = seqData[0] as { sequence_id: string; encf: string; expiration_date: string };
  const issueDate = new Date();

  // 5. Ensamblar XML oficial sin firma
  const { xml, isRfce } = buildEcfXml({
    profile,
    ecfType: params.ecfType,
    encf: reserved.encf,
    issueDate,
    expirationDate: reserved.expiration_date,
    buyerRnc: params.buyerRnc,
    buyerName: params.buyerName,
    calculation,
  });

  // 6. Persistir inmediatamente en estado 'pendiente'
  const { data: doc, error: docError } = await supabase
    .from('ecf_documents')
    .insert({
      sale_id: params.saleId || null,
      fiscal_profile_id: profile.id,
      sequence_id: reserved.sequence_id,
      ecf_type: params.ecfType,
      encf: reserved.encf,
      idempotency_key: params.idempotencyKey,
      ambiente: profile.ambiente,
      service_type: params.serviceType,
      buyer_rnc: params.buyerRnc?.replace(/\D/g, '') || null,
      buyer_name: params.buyerName || null,
      buyer_email: params.buyerEmail || null,
      issue_date: issueDate.toISOString(),
      expiration_date: reserved.expiration_date,
      currency: 'DOP',
      subtotal_cents: calculation.subtotalCents,
      discount_cents: calculation.discountCents,
      surcharge_cents: calculation.surchargeCents,
      itbis_18_cents: calculation.itbis18Cents,
      itbis_16_cents: calculation.itbis16Cents,
      itbis_total_cents: calculation.itbisTotalCents,
      exempt_cents: calculation.exemptCents,
      non_billable_cents: calculation.nonBillableCents,
      legal_tip_cents: calculation.legalTipCents,
      total_cents: calculation.totalCents,
      is_rfce: isRfce,
      xml_unsigned: xml,
      dgii_status: 'pendiente',
      created_by: params.createdBy || null,
    })
    .select('*')
    .single();

  if (docError || !doc) {
    throw new Error(docError?.message || 'Error guardando el comprobante electrónico');
  }

  // 7. Guardar ítems históricos congelados
  const itemsPayload = calculation.lines.map((line) => ({
    ecf_document_id: doc.id,
    line_number: line.lineNumber,
    dish_id: line.dishId || null,
    item_name: line.name,
    tax_classification: line.taxClassification,
    quantity: line.quantity,
    unit_price_cents: line.unitPriceCents,
    unit_price_4dec: line.unitPrice4Dec,
    discount_cents: line.discountCents,
    surcharge_cents: line.surchargeCents,
    subtotal_cents: line.subtotalCents,
    itbis_cents: line.itbisCents,
    total_cents: line.totalCents,
  }));

  const { error: itemsError } = await supabase.from('ecf_items').insert(itemsPayload);
  if (itemsError) {
    console.error('Error guardando ecf_items:', itemsError);
  }

  if (params.saleId) {
    await supabase.from('sales').update({ ecf_document_id: doc.id }).eq('id', params.saleId);
  }

  // 8. Transmisión asíncrona opcional (no bloquea la venta si falla)
  if (profile.auto_transmit) {
    try {
      const updated = await transmitEcfDocument(doc.id);
      return { document: updated, transmitted: true };
    } catch (err) {
      return {
        document: doc as EcfDocumentRecord,
        transmitted: false,
        transmitError: err instanceof Error ? err.message : 'Error de conexión con proveedor DGII',
      };
    }
  }

  return { document: doc as EcfDocumentRecord, transmitted: false };
}

export async function transmitEcfDocument(ecfDocumentId: string): Promise<EcfDocumentRecord> {
  const { data, error } = await supabase.functions.invoke('ecf-transmit', {
    body: { action: 'transmit', ecf_document_id: ecfDocumentId },
  });
  if (error) throw new Error(error.message || 'Error invocando servicio de transmisión e-CF');
  if (data?.error) throw new Error(data.error);
  return data.document as EcfDocumentRecord;
}

export async function checkEcfStatus(ecfDocumentId: string): Promise<EcfDocumentRecord> {
  const { data, error } = await supabase.functions.invoke('ecf-transmit', {
    body: { action: 'check_status', ecf_document_id: ecfDocumentId },
  });
  if (error) throw new Error(error.message || 'Error consultando estado en DGII');
  if (data?.error) throw new Error(data.error);
  return data.document as EcfDocumentRecord;
}

export async function emitCreditNoteE34(params: {
  referencedEcfId: string;
  modificationCode: CreditNoteModificationCode;
  itemsToCredit: Array<{ ecfItemId: string; quantity: number }>;
  idempotencyKey: string;
  createdBy?: string | null;
}): Promise<EcfDocumentRecord> {
  const { data: existing } = await supabase
    .from('ecf_documents')
    .select('*')
    .eq('idempotency_key', params.idempotencyKey)
    .maybeSingle();
  if (existing) return existing as EcfDocumentRecord;

  const { data: origDoc, error: origErr } = await supabase
    .from('ecf_documents')
    .select('*')
    .eq('id', params.referencedEcfId)
    .single();
  if (origErr || !origDoc) throw new Error('No se encontró el comprobante original.');

  const { data: origItems, error: itemsErr } = await supabase
    .from('ecf_items')
    .select('*')
    .eq('ecf_document_id', origDoc.id)
    .order('line_number', { ascending: true });
  if (itemsErr || !origItems) throw new Error('No se pudieron cargar los ítems históricos.');

  const profile = await getFiscalProfile();
  if (!profile || profile.dgii_status !== 'habilitado') {
    throw new Error('El emisor no está habilitado ante la DGII.');
  }

  const lines: FiscalLineInput[] = [];
  for (const req of params.itemsToCredit) {
    const item = origItems.find((i: any) => i.id === req.ecfItemId);
    if (!item) continue;
    const available = Number(item.quantity) - Number(item.credited_quantity || 0);
    if (req.quantity <= 0 || req.quantity > available + 0.0001) {
      throw new Error(`Cantidad a acreditar excede lo disponible para ${item.item_name} (disponible: ${available}).`);
    }
    lines.push({
      dishId: item.dish_id,
      name: item.item_name,
      quantity: req.quantity,
      unitPrice: Number(item.unit_price_4dec),
      taxClassification: item.tax_classification,
    });
  }

  if (!lines.length) throw new Error('Debe seleccionar al menos un ítem para acreditar.');

  const calculation = calculateFiscalTotals({
    lines,
    taxInclusivePrices: false, // unit_price_4dec ya es neto sin impuesto
    serviceType: origDoc.service_type as ServiceType,
    legalTipRate: profile.legal_tip_rate ?? 0.1,
  });

  const indicator = calculateCreditNoteIndicator(origDoc.issue_date);

  const { data: seqData, error: seqError } = await supabase.rpc('reserve_ecf_sequence', {
    p_fiscal_profile_id: profile.id,
    p_ecf_type: 'E34',
  });
  if (seqError || !seqData?.[0]) {
    throw new Error(seqError?.message || 'No hay secuencia activa para E34.');
  }

  const reserved = seqData[0] as { sequence_id: string; encf: string; expiration_date: string };
  const issueDate = new Date();

  const { xml } = buildEcfXml({
    profile,
    ecfType: 'E34',
    encf: reserved.encf,
    issueDate,
    expirationDate: reserved.expiration_date,
    buyerRnc: origDoc.buyer_rnc,
    buyerName: origDoc.buyer_name,
    calculation,
    referencedEncf: origDoc.encf,
    referencedIssueDate: origDoc.issue_date,
    modificationCode: params.modificationCode,
    creditNoteIndicator: indicator,
  });

  const { data: newDoc, error: insertErr } = await supabase
    .from('ecf_documents')
    .insert({
      sale_id: origDoc.sale_id,
      fiscal_profile_id: profile.id,
      sequence_id: reserved.sequence_id,
      ecf_type: 'E34',
      encf: reserved.encf,
      idempotency_key: params.idempotencyKey,
      ambiente: profile.ambiente,
      service_type: origDoc.service_type,
      buyer_rnc: origDoc.buyer_rnc,
      buyer_name: origDoc.buyer_name,
      issue_date: issueDate.toISOString(),
      expiration_date: reserved.expiration_date,
      currency: origDoc.currency,
      subtotal_cents: calculation.subtotalCents,
      discount_cents: calculation.discountCents,
      surcharge_cents: calculation.surchargeCents,
      itbis_18_cents: calculation.itbis18Cents,
      itbis_16_cents: calculation.itbis16Cents,
      itbis_total_cents: calculation.itbisTotalCents,
      exempt_cents: calculation.exemptCents,
      non_billable_cents: calculation.nonBillableCents,
      legal_tip_cents: calculation.legalTipCents,
      total_cents: calculation.totalCents,
      is_rfce: false,
      xml_unsigned: xml,
      dgii_status: 'pendiente',
      modification_code: params.modificationCode,
      referenced_ecf_id: origDoc.id,
      referenced_encf: origDoc.encf,
      referenced_issue_date: origDoc.issue_date,
      credit_note_indicator: indicator,
      created_by: params.createdBy || null,
    })
    .select('*')
    .single();

  if (insertErr || !newDoc) throw new Error(insertErr?.message || 'Error creando Nota de Crédito E34.');

  // Actualizar cantidades acreditadas en ítems originales
  for (const req of params.itemsToCredit) {
    const item = origItems.find((i: any) => i.id === req.ecfItemId);
    if (!item) continue;
    const newCredited = Number(item.credited_quantity || 0) + req.quantity;
    await supabase
      .from('ecf_items')
      .update({ credited_quantity: newCredited })
      .eq('id', item.id);
  }

  return newDoc as EcfDocumentRecord;
}
