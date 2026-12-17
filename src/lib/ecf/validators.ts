import { EcfType, FiscalCalculationResult, FiscalLineInput, FiscalProfile } from './types';

export const CONSUMO_RNC_THRESHOLD_CENTS = 250000 * 100; // RD$ 250,000.00

/**
 * Valida un RNC (9 dígitos) o Cédula (11 dígitos) dominicano según algoritmo oficial DGII.
 */
export function validateRncOrCedula(raw: string): { valid: boolean; clean: string; type?: 'RNC' | 'CEDULA'; error?: string } {
  const clean = raw.replace(/\D/g, '');

  if (clean.length === 9) {
    const weights = [7, 9, 8, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      sum += parseInt(clean[i], 10) * weights[i];
    }
    const remainder = sum % 11;
    let checkDigit: number;
    if (remainder === 0) checkDigit = 2;
    else if (remainder === 1) checkDigit = 1;
    else checkDigit = 11 - remainder;

    if (checkDigit !== parseInt(clean[8], 10)) {
      return { valid: false, clean, type: 'RNC', error: 'Dígito verificador de RNC inválido' };
    }
    return { valid: true, clean, type: 'RNC' };
  }

  if (clean.length === 11) {
    const weights = [1, 2, 1, 2, 1, 2, 1, 2, 1, 2];
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      let product = parseInt(clean[i], 10) * weights[i];
      if (product >= 10) {
        product = Math.floor(product / 10) + (product % 10);
      }
      sum += product;
    }
    const checkDigit = (10 - (sum % 10)) % 10;
    if (checkDigit !== parseInt(clean[10], 10)) {
      return { valid: false, clean, type: 'CEDULA', error: 'Dígito verificador de Cédula inválido' };
    }
    return { valid: true, clean, type: 'CEDULA' };
  }

  return { valid: false, clean, error: 'El RNC debe tener 9 dígitos o la Cédula 11 dígitos' };
}

/**
 * Regla oficial de los 30 días en zona horaria America/Santo_Domingo.
 * Retorna 0 si han pasado <= 30 días (deduce ITBIS), 1 si han pasado > 30 días (sin deducción ITBIS).
 */
export function calculateCreditNoteIndicator(originalIssueDate: Date | string, creditNoteDate: Date = new Date()): 0 | 1 {
  const toSantoDomingoMidnight = (d: Date) => {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santo_Domingo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const [y, m, day] = fmt.format(d).split('-').map(Number);
    return Date.UTC(y, m - 1, day);
  };

  const orig = typeof originalIssueDate === 'string' ? new Date(originalIssueDate) : originalIssueDate;
  const diffDays = Math.floor((toSantoDomingoMidnight(creditNoteDate) - toSantoDomingoMidnight(orig)) / (1000 * 60 * 60 * 24));
  return diffDays <= 30 ? 0 : 1;
}

export interface PreEmissionValidationInput {
  profile: FiscalProfile | null;
  ecfType: EcfType;
  buyerRnc?: string | null;
  buyerName?: string | null;
  lines: FiscalLineInput[];
  calculation: FiscalCalculationResult;
  idempotencyKey: string;
}

export function validatePreEmission(input: PreEmissionValidationInput): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const { profile, ecfType, buyerRnc, lines, calculation, idempotencyKey } = input;

  if (!profile) {
    errors.push('No existe un perfil fiscal configurado para el emisor.');
    return { valid: false, errors };
  }

  if (profile.dgii_status !== 'habilitado') {
    errors.push(`El emisor no está habilitado ante la DGII (estado actual: ${profile.dgii_status}).`);
  }

  if (!profile.enabled_types.includes(ecfType)) {
    errors.push(`El tipo de comprobante ${ecfType} no está habilitado en el perfil fiscal.`);
  }

  if (!idempotencyKey || idempotencyKey.trim().length < 8) {
    errors.push('Se requiere una clave de idempotencia determinista válida.');
  }

  if (!lines.length) {
    errors.push('El comprobante debe contener al menos un ítem.');
  }

  lines.forEach((line, idx) => {
    if (!line.taxClassification) {
      errors.push(`El ítem #${idx + 1} (${line.name}) no tiene clasificación fiscal asignada.`);
    }
    if (line.quantity <= 0) {
      errors.push(`El ítem #${idx + 1} (${line.name}) debe tener cantidad mayor a 0.`);
    }
  });

  const requiresBuyerRnc =
    ecfType === 'E31' ||
    ecfType === 'E44' ||
    ecfType === 'E45' ||
    (ecfType === 'E32' && calculation.totalCents >= CONSUMO_RNC_THRESHOLD_CENTS);

  if (requiresBuyerRnc) {
    if (!buyerRnc || !buyerRnc.trim()) {
      errors.push(
        ecfType === 'E32'
          ? 'Para facturas de consumo (E32) >= RD$ 250,000 es obligatorio el RNC o Cédula del cliente.'
          : `El RNC o Cédula del cliente es obligatorio para comprobantes ${ecfType}.`
      );
    } else {
      const check = validateRncOrCedula(buyerRnc);
      if (!check.valid) {
        errors.push(`RNC/Cédula del cliente inválido: ${check.error}`);
      }
    }
  } else if (buyerRnc && buyerRnc.trim()) {
    const check = validateRncOrCedula(buyerRnc);
    if (!check.valid) {
      errors.push(`RNC/Cédula del cliente inválido: ${check.error}`);
    }
  }

  const expectedTotal =
    calculation.subtotalCents -
    calculation.discountCents +
    calculation.surchargeCents +
    calculation.itbisTotalCents +
    calculation.legalTipCents;

  if (Math.abs(expectedTotal - calculation.totalCents) > 1) {
    errors.push('Inconsistencia matemática entre subtotales, impuestos, propina y total.');
  }

  return { valid: errors.length === 0, errors };
}
