export type EcfType = 'E31' | 'E32' | 'E33' | 'E34' | 'E41' | 'E43' | 'E44' | 'E45' | 'E46' | 'E47';

export type TaxClassification = '18' | '16' | '0' | 'exento' | 'no_facturable';

export type ServiceType = 'mesa' | 'llevar' | 'delivery';

export type DgiiEnvironment = 'certificacion' | 'produccion';

export type DgiiStatus =
  | 'pendiente'
  | 'en_proceso'
  | 'aceptado'
  | 'aceptado_condicional'
  | 'rechazado';

export type SequenceStatus = 'activo' | 'agotado' | 'vencido' | 'pausado';

export type CreditNoteModificationCode = 1 | 2 | 3 | 4 | 5;

export const ECF_TYPE_LABELS: Record<EcfType, string> = {
  E31: 'Crédito Fiscal (E31)',
  E32: 'Consumo (E32)',
  E33: 'Nota de Débito (E33)',
  E34: 'Nota de Crédito (E34)',
  E41: 'Compras (E41)',
  E43: 'Gastos Menores (E43)',
  E44: 'Regímenes Especiales (E44)',
  E45: 'Gubernamental (E45)',
  E46: 'Exportaciones (E46)',
  E47: 'Pagos al Exterior (E47)',
};

export const TAX_CLASSIFICATION_LABELS: Record<TaxClassification, string> = {
  '18': 'ITBIS 18%',
  '16': 'ITBIS 16%',
  '0': 'ITBIS 0%',
  exento: 'Exento',
  no_facturable: 'No facturable',
};

export const MODIFICATION_CODE_LABELS: Record<CreditNoteModificationCode, string> = {
  1: '1 - Anulación total',
  2: '2 - Corrección de texto (monto 0)',
  3: '3 - Devolución parcial o descuento',
  4: '4 - Reemplazo de e-CF emitido en contingencia',
  5: '5 - Referencia a factura de consumo',
};

export interface FiscalProfile {
  id: string;
  rnc: string;
  razon_social: string;
  nombre_comercial?: string | null;
  direccion_fiscal: string;
  municipio?: string | null;
  provincia?: string | null;
  telefono?: string | null;
  email?: string | null;
  ambiente: DgiiEnvironment;
  dgii_status: 'pendiente' | 'en_proceso' | 'habilitado' | 'suspendido';
  enabled_types: EcfType[];
  tax_inclusive_prices: boolean;
  legal_tip_rate: number;
  provider_name?: string | null;
  provider_endpoint?: string | null;
  auto_transmit: boolean;
}

export interface EcfSequence {
  id: string;
  fiscal_profile_id: string;
  ecf_type: EcfType;
  range_start: number;
  range_end: number;
  current_number: number;
  expiration_date: string;
  status: SequenceStatus;
  authorization_number?: string | null;
}

export interface FiscalLineInput {
  dishId?: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  taxClassification: TaxClassification | null | undefined;
  discountAmount?: number;
  surchargeAmount?: number;
}

export interface FiscalCalculatedLine {
  lineNumber: number;
  dishId?: string | null;
  name: string;
  taxClassification: TaxClassification;
  quantity: number;
  unitPriceCents: number;
  unitPrice4Dec: number;
  discountCents: number;
  surchargeCents: number;
  subtotalCents: number;
  itbisCents: number;
  totalCents: number;
}

export interface FiscalCalculationResult {
  lines: FiscalCalculatedLine[];
  subtotalCents: number;
  discountCents: number;
  surchargeCents: number;
  itbis18Cents: number;
  itbis16Cents: number;
  itbisTotalCents: number;
  exemptCents: number;
  nonBillableCents: number;
  legalTipCents: number;
  totalCents: number;
}

export interface EcfDocumentRecord {
  id: string;
  sale_id?: string | null;
  fiscal_profile_id: string;
  sequence_id?: string | null;
  ecf_type: EcfType;
  encf: string;
  idempotency_key: string;
  ambiente: DgiiEnvironment;
  service_type: ServiceType;
  buyer_rnc?: string | null;
  buyer_name?: string | null;
  buyer_email?: string | null;
  issue_date: string;
  expiration_date?: string | null;
  currency: string;
  subtotal_cents: number;
  discount_cents: number;
  surcharge_cents: number;
  itbis_18_cents: number;
  itbis_16_cents: number;
  itbis_total_cents: number;
  exempt_cents: number;
  non_billable_cents: number;
  legal_tip_cents: number;
  total_cents: number;
  is_rfce: boolean;
  xml_unsigned: string;
  xml_signed?: string | null;
  dgii_status: DgiiStatus;
  track_id?: string | null;
  security_code?: string | null;
  signed_at?: string | null;
  qr_url?: string | null;
  dgii_messages?: Array<{ code?: string; message: string }>;
  modification_code?: CreditNoteModificationCode | null;
  referenced_ecf_id?: string | null;
  referenced_encf?: string | null;
  referenced_issue_date?: string | null;
  credit_note_indicator?: 0 | 1 | null;
  created_at: string;
}
