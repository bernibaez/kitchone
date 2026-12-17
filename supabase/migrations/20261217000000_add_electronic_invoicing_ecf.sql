-- ============================================================================
-- Facturación Electrónica DGII (e-CF) - República Dominicana
-- ============================================================================

-- 1. Perfil fiscal del emisor
CREATE TABLE IF NOT EXISTS public.fiscal_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rnc text NOT NULL,
  razon_social text NOT NULL,
  nombre_comercial text,
  direccion_fiscal text NOT NULL,
  municipio text,
  provincia text,
  telefono text,
  email text,
  ambiente text NOT NULL DEFAULT 'certificacion' CHECK (ambiente IN ('certificacion', 'produccion')),
  dgii_status text NOT NULL DEFAULT 'pendiente' CHECK (dgii_status IN ('pendiente', 'en_proceso', 'habilitado', 'suspendido')),
  enabled_types text[] NOT NULL DEFAULT ARRAY['E31', 'E32', 'E34']::text[],
  tax_inclusive_prices boolean NOT NULL DEFAULT true,
  legal_tip_rate numeric(5,4) NOT NULL DEFAULT 0.1000,
  provider_name text DEFAULT 'dgii_adapter',
  provider_endpoint text,
  auto_transmit boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Secuencias autorizadas (e-NCF)
CREATE TABLE IF NOT EXISTS public.ecf_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_profile_id uuid NOT NULL REFERENCES public.fiscal_profiles(id) ON DELETE CASCADE,
  ecf_type text NOT NULL CHECK (ecf_type IN ('E31','E32','E33','E34','E41','E43','E44','E45','E46','E47')),
  range_start bigint NOT NULL CHECK (range_start >= 1),
  range_end bigint NOT NULL CHECK (range_end >= range_start),
  current_number bigint NOT NULL DEFAULT 0,
  expiration_date date NOT NULL,
  status text NOT NULL DEFAULT 'activo' CHECK (status IN ('activo', 'agotado', 'vencido', 'pausado')),
  authorization_number text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ecf_sequences_type_status ON public.ecf_sequences(ecf_type, status);

-- 3. Comprobantes electrónicos (e-CF)
CREATE TABLE IF NOT EXISTS public.ecf_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid REFERENCES public.sales(id) ON DELETE SET NULL,
  fiscal_profile_id uuid NOT NULL REFERENCES public.fiscal_profiles(id),
  sequence_id uuid REFERENCES public.ecf_sequences(id),
  ecf_type text NOT NULL CHECK (ecf_type IN ('E31','E32','E33','E34','E41','E43','E44','E45','E46','E47')),
  encf varchar(13) NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  ambiente text NOT NULL CHECK (ambiente IN ('certificacion', 'produccion')),
  service_type text NOT NULL DEFAULT 'mesa' CHECK (service_type IN ('mesa', 'llevar', 'delivery')),
  buyer_rnc text,
  buyer_name text,
  buyer_email text,
  issue_date timestamptz NOT NULL DEFAULT now(),
  expiration_date date,
  currency text NOT NULL DEFAULT 'DOP',
  subtotal_cents bigint NOT NULL DEFAULT 0,
  discount_cents bigint NOT NULL DEFAULT 0,
  surcharge_cents bigint NOT NULL DEFAULT 0,
  itbis_18_cents bigint NOT NULL DEFAULT 0,
  itbis_16_cents bigint NOT NULL DEFAULT 0,
  itbis_total_cents bigint NOT NULL DEFAULT 0,
  exempt_cents bigint NOT NULL DEFAULT 0,
  non_billable_cents bigint NOT NULL DEFAULT 0,
  legal_tip_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  is_rfce boolean NOT NULL DEFAULT false,
  xml_unsigned text NOT NULL,
  xml_signed text,
  dgii_status text NOT NULL DEFAULT 'pendiente' CHECK (dgii_status IN ('pendiente', 'en_proceso', 'aceptado', 'aceptado_condicional', 'rechazado')),
  track_id text,
  security_code varchar(6),
  signed_at timestamptz,
  qr_url text,
  dgii_messages jsonb DEFAULT '[]'::jsonb,
  modification_code int CHECK (modification_code IN (1, 2, 3, 4, 5)),
  referenced_ecf_id uuid REFERENCES public.ecf_documents(id),
  referenced_encf varchar(13),
  referenced_issue_date timestamptz,
  credit_note_indicator int CHECK (credit_note_indicator IN (0, 1)),
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ecf_documents_status ON public.ecf_documents(dgii_status);
CREATE INDEX IF NOT EXISTS idx_ecf_documents_type_date ON public.ecf_documents(ecf_type, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_ecf_documents_sale_id ON public.ecf_documents(sale_id);
CREATE INDEX IF NOT EXISTS idx_ecf_documents_referenced ON public.ecf_documents(referenced_ecf_id);

-- 4. Ítems históricos congelados del comprobante
CREATE TABLE IF NOT EXISTS public.ecf_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ecf_document_id uuid NOT NULL REFERENCES public.ecf_documents(id) ON DELETE CASCADE,
  line_number int NOT NULL,
  dish_id uuid REFERENCES public.dishes(id) ON DELETE SET NULL,
  item_name text NOT NULL,
  tax_classification text NOT NULL CHECK (tax_classification IN ('18', '16', '0', 'exento', 'no_facturable')),
  quantity numeric(12,4) NOT NULL,
  unit_price_cents bigint NOT NULL,
  unit_price_4dec numeric(14,4) NOT NULL,
  discount_cents bigint NOT NULL DEFAULT 0,
  surcharge_cents bigint NOT NULL DEFAULT 0,
  subtotal_cents bigint NOT NULL DEFAULT 0,
  itbis_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  credited_quantity numeric(12,4) NOT NULL DEFAULT 0,
  credited_amount_cents bigint NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_ecf_items_doc ON public.ecf_items(ecf_document_id);

-- 5. Bitácora de auditoría de transmisiones
CREATE TABLE IF NOT EXISTS public.ecf_transmission_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ecf_document_id uuid NOT NULL REFERENCES public.ecf_documents(id) ON DELETE CASCADE,
  attempt_number int NOT NULL DEFAULT 1,
  action text NOT NULL CHECK (action IN ('transmit', 'check_status')),
  http_status int,
  request_payload text,
  response_payload jsonb,
  error_message text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ecf_logs_doc ON public.ecf_transmission_logs(ecf_document_id, created_at DESC);

-- 6. Cierres de periodo fiscal
CREATE TABLE IF NOT EXISTS public.fiscal_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_year int NOT NULL,
  period_month int NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  status text NOT NULL DEFAULT 'abierto' CHECK (status IN ('abierto', 'cerrado')),
  closed_at timestamptz,
  closed_by uuid REFERENCES auth.users(id),
  reopened_at timestamptz,
  reopened_by uuid REFERENCES auth.users(id),
  notes text,
  UNIQUE (period_year, period_month)
);

-- 7. Extensiones a tablas existentes
ALTER TABLE public.dishes
  ADD COLUMN IF NOT EXISTS tax_classification text NOT NULL DEFAULT '18'
  CHECK (tax_classification IN ('18', '16', '0', 'exento', 'no_facturable'));

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS service_type text NOT NULL DEFAULT 'mesa'
  CHECK (service_type IN ('mesa', 'llevar', 'delivery'));

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS ecf_document_id uuid REFERENCES public.ecf_documents(id) ON DELETE SET NULL;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS idempotency_key text;

-- 8. Función RPC atómica para reserva de e-NCF (13 caracteres: E + 2 dígitos + 10 dígitos)
CREATE OR REPLACE FUNCTION public.reserve_ecf_sequence(
  p_fiscal_profile_id uuid,
  p_ecf_type text
)
RETURNS TABLE (
  sequence_id uuid,
  encf varchar(13),
  expiration_date date
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_seq RECORD;
  v_next_num bigint;
  v_type_digits text;
  v_encf varchar(13);
BEGIN
  SELECT *
  INTO v_seq
  FROM public.ecf_sequences
  WHERE fiscal_profile_id = p_fiscal_profile_id
    AND ecf_type = p_ecf_type
    AND status = 'activo'
  ORDER BY expiration_date ASC, range_start ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hay secuencia activa autorizada para el tipo %', p_ecf_type;
  END IF;

  IF v_seq.expiration_date < CURRENT_DATE THEN
    UPDATE public.ecf_sequences SET status = 'vencido', updated_at = now() WHERE id = v_seq.id;
    RAISE EXCEPTION 'La secuencia para % está vencida (vencimiento: %)', p_ecf_type, v_seq.expiration_date;
  END IF;

  IF v_seq.current_number < v_seq.range_start THEN
    v_next_num := v_seq.range_start;
  ELSE
    v_next_num := v_seq.current_number + 1;
  END IF;

  IF v_next_num > v_seq.range_end THEN
    UPDATE public.ecf_sequences SET status = 'agotado', updated_at = now() WHERE id = v_seq.id;
    RAISE EXCEPTION 'La secuencia para % se ha agotado (límite: %)', p_ecf_type, v_seq.range_end;
  END IF;

  UPDATE public.ecf_sequences
  SET current_number = v_next_num,
      status = CASE WHEN v_next_num >= range_end THEN 'agotado' ELSE 'activo' END,
      updated_at = now()
  WHERE id = v_seq.id;

  v_type_digits := substring(p_ecf_type from 2 for 2);
  v_encf := 'E' || v_type_digits || lpad(v_next_num::text, 10, '0');

  sequence_id := v_seq.id;
  encf := v_encf;
  expiration_date := v_seq.expiration_date;
  RETURN NEXT;
END;
$$;

-- 9. RLS Policies
ALTER TABLE public.fiscal_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecf_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecf_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecf_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecf_transmission_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_periods ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated read fiscal_profiles" ON public.fiscal_profiles FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write fiscal_profiles" ON public.fiscal_profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read ecf_sequences" ON public.ecf_sequences FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write ecf_sequences" ON public.ecf_sequences FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read ecf_documents" ON public.ecf_documents FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write ecf_documents" ON public.ecf_documents FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read ecf_items" ON public.ecf_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write ecf_items" ON public.ecf_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read ecf_transmission_logs" ON public.ecf_transmission_logs FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write ecf_transmission_logs" ON public.ecf_transmission_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read fiscal_periods" ON public.fiscal_periods FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write fiscal_periods" ON public.fiscal_periods FOR ALL TO authenticated USING (true) WITH CHECK (true);
