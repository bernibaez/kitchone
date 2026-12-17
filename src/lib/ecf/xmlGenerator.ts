import { CONSUMO_RNC_THRESHOLD_CENTS } from './validators';
import {
  CreditNoteModificationCode,
  DgiiEnvironment,
  EcfType,
  FiscalCalculationResult,
  FiscalProfile,
  TaxClassification,
} from './types';

function escapeXml(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDgiiDate(date: Date): string {
  const fmt = new Intl.DateTimeFormat('es-DO', {
    timeZone: 'America/Santo_Domingo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return fmt.format(date).replace(/\//g, '-');
}

function formatDgiiDateTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Santo_Domingo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('day')}-${get('month')}-${get('year')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

function getIndicadorFacturacion(c: TaxClassification): number {
  switch (c) {
    case '18':
      return 1;
    case '16':
      return 2;
    case '0':
      return 3;
    case 'exento':
      return 4;
    case 'no_facturable':
      return 0;
  }
}

export interface BuildEcfXmlInput {
  profile: FiscalProfile;
  ecfType: EcfType;
  encf: string;
  issueDate: Date;
  expirationDate?: string | null;
  buyerRnc?: string | null;
  buyerName?: string | null;
  calculation: FiscalCalculationResult;
  forceFullEcf?: boolean;
  referencedEncf?: string | null;
  referencedIssueDate?: Date | string | null;
  modificationCode?: CreditNoteModificationCode | null;
  creditNoteIndicator?: 0 | 1 | null;
}

export function buildEcfXml(input: BuildEcfXmlInput): { xml: string; isRfce: boolean } {
  const {
    profile,
    ecfType,
    encf,
    issueDate,
    expirationDate,
    buyerRnc,
    buyerName,
    calculation,
    forceFullEcf = false,
    referencedEncf,
    referencedIssueDate,
    modificationCode,
    creditNoteIndicator,
  } = input;

  const isRfce =
    !forceFullEcf &&
    ecfType === 'E32' &&
    calculation.totalCents < CONSUMO_RNC_THRESHOLD_CENTS;

  const typeCode = ecfType.slice(1); // e.g. '31', '32', '34'
  const fechaEmision = formatDgiiDate(issueDate);
  const fechaVenc = expirationDate ? formatDgiiDate(new Date(expirationDate)) : '';

  if (isRfce) {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<RFCE>
  <Encabezado>
    <Version>1.0</Version>
    <IdDoc>
      <TipoeCF>${typeCode}</TipoeCF>
      <eNCF>${escapeXml(encf)}</eNCF>
      <TipoIngresos>01</TipoIngresos>
      <TipoPago>1</TipoPago>
    </IdDoc>
    <Emisor>
      <RNCEmisor>${escapeXml(profile.rnc.replace(/\D/g, ''))}</RNCEmisor>
      <RazonSocialEmisor>${escapeXml(profile.razon_social)}</RazonSocialEmisor>
      <FechaEmision>${fechaEmision}</FechaEmision>
    </Emisor>
    <Totales>
      <MontoGravadoTotal>${centsToAmount(calculation.subtotalCents - calculation.exemptCents - calculation.nonBillableCents)}</MontoGravadoTotal>
      <MontoExento>${centsToAmount(calculation.exemptCents)}</MontoExento>
      <TotalITBIS>${centsToAmount(calculation.itbisTotalCents)}</TotalITBIS>
      <MontoNoFacturable>${centsToAmount(calculation.nonBillableCents)}</MontoNoFacturable>
      <MontoTotal>${centsToAmount(calculation.totalCents)}</MontoTotal>
    </Totales>
  </Encabezado>
</RFCE>`;
    return { xml, isRfce: true };
  }

  const itemsXml = calculation.lines
    .map(
      (line) => `    <Item>
      <NumeroLinea>${line.lineNumber}</NumeroLinea>
      <IndicadorFacturacion>${getIndicadorFacturacion(line.taxClassification)}</IndicadorFacturacion>
      <NombreItem>${escapeXml(line.name)}</NombreItem>
      <IndicadorBienoServicio>2</IndicadorBienoServicio>
      <CantidadItem>${line.quantity.toFixed(2)}</CantidadItem>
      <PrecioUnitarioItem>${line.unitPrice4Dec.toFixed(4)}</PrecioUnitarioItem>
      ${line.discountCents > 0 ? `<DescuentoMonto>${centsToAmount(line.discountCents)}</DescuentoMonto>` : ''}
      ${line.surchargeCents > 0 ? `<RecargoMonto>${centsToAmount(line.surchargeCents)}</RecargoMonto>` : ''}
      <MontoItem>${centsToAmount(line.totalCents)}</MontoItem>
    </Item>`
    )
    .join('\n');

  const propinaXml =
    calculation.legalTipCents > 0
      ? `      <ImpuestosAdicionales>
        <ImpuestoAdicional>
          <TipoImpuesto>001</TipoImpuesto>
          <TasaImpuestoAdicional>10.00</TasaImpuestoAdicional>
          <MontoImpuestoSelectivoConsumoEspecifico>0.00</MontoImpuestoSelectivoConsumoEspecifico>
          <OtrosImpuestosAdicionales>${centsToAmount(calculation.legalTipCents)}</OtrosImpuestosAdicionales>
        </ImpuestoAdicional>
      </ImpuestosAdicionales>`
      : '';

  const refDateStr = referencedIssueDate
    ? formatDgiiDate(typeof referencedIssueDate === 'string' ? new Date(referencedIssueDate) : referencedIssueDate)
    : '';

  const refXml =
    ecfType === 'E34' && referencedEncf
      ? `  <InformacionReferencia>
    <NCFModificado>${escapeXml(referencedEncf)}</NCFModificado>
    <FechaNCFModificado>${refDateStr}</FechaNCFModificado>
    <CodigoModificacion>${modificationCode || 1}</CodigoModificacion>
  </InformacionReferencia>`
      : '';

  const xml = `<?xml version="1.0" encoding="utf-8"?>
<ECF>
  <Encabezado>
    <Version>1.0</Version>
    <IdDoc>
      <TipoeCF>${typeCode}</TipoeCF>
      <eNCF>${escapeXml(encf)}</eNCF>
      ${fechaVenc ? `<FechaVencimientoSecuencia>${fechaVenc}</FechaVencimientoSecuencia>` : ''}
      ${ecfType === 'E34' && creditNoteIndicator !== undefined && creditNoteIndicator !== null ? `<IndicadorNotaCredito>${creditNoteIndicator}</IndicadorNotaCredito>` : ''}
      <IndicadorMontoGravado>${profile.tax_inclusive_prices ? 1 : 0}</IndicadorMontoGravado>
      <TipoIngresos>01</TipoIngresos>
      <TipoPago>1</TipoPago>
    </IdDoc>
    <Emisor>
      <RNCEmisor>${escapeXml(profile.rnc.replace(/\D/g, ''))}</RNCEmisor>
      <RazonSocialEmisor>${escapeXml(profile.razon_social)}</RazonSocialEmisor>
      ${profile.nombre_comercial ? `<NombreComercial>${escapeXml(profile.nombre_comercial)}</NombreComercial>` : ''}
      <DireccionEmisor>${escapeXml(profile.direccion_fiscal)}</DireccionEmisor>
      <FechaEmision>${fechaEmision}</FechaEmision>
    </Emisor>
    <Comprador>
      ${buyerRnc ? `<RNCComprador>${escapeXml(buyerRnc.replace(/\D/g, ''))}</RNCComprador>` : ''}
      ${buyerName ? `<RazonSocialComprador>${escapeXml(buyerName)}</RazonSocialComprador>` : ''}
    </Comprador>
    <Totales>
      <MontoGravadoTotal>${centsToAmount(calculation.subtotalCents - calculation.exemptCents - calculation.nonBillableCents)}</MontoGravadoTotal>
      <MontoExento>${centsToAmount(calculation.exemptCents)}</MontoExento>
      <ITBIS1>${centsToAmount(calculation.itbis18Cents)}</ITBIS1>
      <ITBIS2>${centsToAmount(calculation.itbis16Cents)}</ITBIS2>
      <TotalITBIS>${centsToAmount(calculation.itbisTotalCents)}</TotalITBIS>
      <MontoNoFacturable>${centsToAmount(calculation.nonBillableCents)}</MontoNoFacturable>
${propinaXml}
      <MontoTotal>${centsToAmount(calculation.totalCents)}</MontoTotal>
    </Totales>
  </Encabezado>
  <DetallesItems>
${itemsXml}
  </DetallesItems>
${refXml}
  <FechaHoraFirma>${formatDgiiDateTime(issueDate)}</FechaHoraFirma>
</ECF>`;

  return { xml, isRfce: false };
}

/**
 * Construye la URL oficial del Timbre Fiscal QR de la DGII.
 */
export function buildDgiiQrUrl(params: {
  ambiente: DgiiEnvironment;
  isRfce: boolean;
  rncEmisor: string;
  rncComprador?: string | null;
  encf: string;
  fechaEmision: Date | string;
  montoTotalCents: number;
  fechaFirma?: Date | string | null;
  codigoSeguridad: string;
}): string {
  const baseHost =
    params.ambiente === 'produccion'
      ? 'https://ecf.dgii.gov.do/ecf'
      : 'https://ecf.dgii.gov.do/testecf';
  const endpoint = params.isRfce ? 'consultatimbreefc' : 'consultatimbre';

  const dEmision = typeof params.fechaEmision === 'string' ? new Date(params.fechaEmision) : params.fechaEmision;
  const dFirma = params.fechaFirma
    ? typeof params.fechaFirma === 'string'
      ? new Date(params.fechaFirma)
      : params.fechaFirma
    : dEmision;

  const qs = new URLSearchParams({
    RncEmisor: params.rncEmisor.replace(/\D/g, ''),
    ENCF: params.encf,
    MontoTotal: (params.montoTotalCents / 100).toFixed(2),
    CodigoSeguridad: params.codigoSeguridad,
  });

  if (!params.isRfce && params.rncComprador) {
    qs.set('RncComprador', params.rncComprador.replace(/\D/g, ''));
  }
  if (!params.isRfce) {
    qs.set('FechaEmision', formatDgiiDate(dEmision));
    qs.set('FechaFirma', formatDgiiDateTime(dFirma));
  }

  return `${baseHost}/${endpoint}?${qs.toString()}`;
}

export interface ParsedEcfXml {
  encf?: string;
  rncEmisor?: string;
  razonSocialEmisor?: string;
  fechaEmision?: string;
  montoTotal?: number;
  items: Array<{ name: string; quantity: number; unitPrice: number; total: number }>;
}

/**
 * Parsea un XML <ECF> o <RFCE> para reconstruir referencias o importar facturas de proveedores.
 */
export function parseEcfXml(xml: string): ParsedEcfXml {
  const getTag = (tag: string) => {
    const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
    return match ? match[1].trim() : undefined;
  };

  const items: ParsedEcfXml['items'] = [];
  const itemRegex = /<Item>([\s\S]*?)<\/Item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(xml)) !== null) {
    const block = m[1];
    const getSub = (tag: string) => {
      const sm = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
      return sm ? sm[1].trim() : '';
    };
    items.push({
      name: getSub('NombreItem'),
      quantity: parseFloat(getSub('CantidadItem') || '1'),
      unitPrice: parseFloat(getSub('PrecioUnitarioItem') || '0'),
      total: parseFloat(getSub('MontoItem') || '0'),
    });
  }

  const montoStr = getTag('MontoTotal');
  return {
    encf: getTag('eNCF'),
    rncEmisor: getTag('RNCEmisor'),
    razonSocialEmisor: getTag('RazonSocialEmisor'),
    fechaEmision: getTag('FechaEmision'),
    montoTotal: montoStr ? parseFloat(montoStr) : undefined,
    items,
  };
}
