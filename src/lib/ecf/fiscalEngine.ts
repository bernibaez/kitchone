import {
  FiscalCalculatedLine,
  FiscalCalculationResult,
  FiscalLineInput,
  ServiceType,
  TaxClassification,
} from './types';

function getTaxRate(classification: TaxClassification): number {
  switch (classification) {
    case '18':
      return 0.18;
    case '16':
      return 0.16;
    case '0':
    case 'exento':
    case 'no_facturable':
    default:
      return 0;
  }
}

export interface CalculateFiscalOptions {
  lines: FiscalLineInput[];
  taxInclusivePrices: boolean;
  serviceType: ServiceType;
  legalTipRate?: number; // default 0.10
  globalDiscountAmount?: number;
  globalSurchargeAmount?: number;
}

/**
 * Motor fiscal exacto en centavos para facturación electrónica DGII.
 */
export function calculateFiscalTotals(options: CalculateFiscalOptions): FiscalCalculationResult {
  const {
    lines,
    taxInclusivePrices,
    serviceType,
    legalTipRate = 0.1,
    globalDiscountAmount = 0,
    globalSurchargeAmount = 0,
  } = options;

  let subtotalCents = 0;
  let lineDiscountCentsTotal = 0;
  let lineSurchargeCentsTotal = 0;
  let itbis18Cents = 0;
  let itbis16Cents = 0;
  let exemptCents = 0;
  let nonBillableCents = 0;

  const calculatedLines: FiscalCalculatedLine[] = lines.map((line, index) => {
    const classification: TaxClassification = line.taxClassification || '18';
    const rate = getTaxRate(classification);
    const qty = Number(line.quantity) || 0;
    const rawUnitPrice = Number(line.unitPrice) || 0;

    // Precio unitario sin impuesto a 4 decimales para el XML DGII
    const netUnitPrice = taxInclusivePrices && rate > 0 ? rawUnitPrice / (1 + rate) : rawUnitPrice;
    const unitPrice4Dec = Math.round(netUnitPrice * 10000) / 10000;
    const unitPriceCents = Math.round(netUnitPrice * 100);

    const grossLineCents = Math.round(netUnitPrice * qty * 100);
    const discountCents = Math.round((line.discountAmount || 0) * 100);
    const surchargeCents = Math.round((line.surchargeAmount || 0) * 100);
    const taxableBaseCents = Math.max(0, grossLineCents - discountCents + surchargeCents);

    const itbisCents = rate > 0 ? Math.round(taxableBaseCents * rate) : 0;
    const totalCents = taxableBaseCents + itbisCents;

    subtotalCents += grossLineCents;
    lineDiscountCentsTotal += discountCents;
    lineSurchargeCentsTotal += surchargeCents;

    if (classification === '18') itbis18Cents += itbisCents;
    else if (classification === '16') itbis16Cents += itbisCents;
    else if (classification === 'exento') exemptCents += taxableBaseCents;
    else if (classification === 'no_facturable') nonBillableCents += taxableBaseCents;

    return {
      lineNumber: index + 1,
      dishId: line.dishId,
      name: line.name,
      taxClassification: classification,
      quantity: qty,
      unitPriceCents,
      unitPrice4Dec,
      discountCents,
      surchargeCents,
      subtotalCents: grossLineCents,
      itbisCents,
      totalCents,
    };
  });

  const globalDiscountCents = Math.round(globalDiscountAmount * 100);
  const globalSurchargeCents = Math.round(globalSurchargeAmount * 100);
  const discountCents = lineDiscountCentsTotal + globalDiscountCents;
  const surchargeCents = lineSurchargeCentsTotal + globalSurchargeCents;
  const itbisTotalCents = itbis18Cents + itbis16Cents;

  // Propina legal (10%): solo aplica en servicio en mesa, sobre el subtotal neto (no forma parte de la base del ITBIS)
  const netBaseForTipCents = Math.max(0, subtotalCents - discountCents + surchargeCents - nonBillableCents);
  const legalTipCents = serviceType === 'mesa' ? Math.round(netBaseForTipCents * legalTipRate) : 0;

  const totalCents =
    subtotalCents -
    discountCents +
    surchargeCents +
    itbisTotalCents +
    legalTipCents;

  return {
    lines: calculatedLines,
    subtotalCents,
    discountCents,
    surchargeCents,
    itbis18Cents,
    itbis16Cents,
    itbisTotalCents,
    exemptCents,
    nonBillableCents,
    legalTipCents,
    totalCents,
  };
}
