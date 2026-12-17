import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, serviceKey);

    const { action, ecf_document_id } = await req.json();
    if (!ecf_document_id) {
      return new Response(JSON.stringify({ error: 'ecf_document_id es requerido' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: doc, error: docErr } = await supabase
      .from('ecf_documents')
      .select('*, fiscal_profiles(*)')
      .eq('id', ecf_document_id)
      .single();

    if (docErr || !doc) {
      return new Response(JSON.stringify({ error: 'Comprobante no encontrado' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { count: prevAttempts } = await supabase
      .from('ecf_transmission_logs')
      .select('id', { count: 'exact', head: true })
      .eq('ecf_document_id', doc.id);

    const attemptNumber = (prevAttempts || 0) + 1;
    const providerUrl = Deno.env.get('DGII_PROVIDER_URL') || doc.fiscal_profiles?.provider_endpoint;
    const providerApiKey = Deno.env.get('DGII_PROVIDER_API_KEY');

    if (!providerUrl) {
      await supabase.from('ecf_transmission_logs').insert({
        ecf_document_id: doc.id,
        attempt_number: attemptNumber,
        action: action === 'check_status' ? 'check_status' : 'transmit',
        http_status: 503,
        error_message: 'Proveedor tecnológico DGII no configurado (DGII_PROVIDER_URL). El comprobante permanece en pendiente.',
      });

      return new Response(
        JSON.stringify({
          document: doc,
          message: 'Proveedor tecnológico no configurado. El comprobante se mantiene en estado pendiente.',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const endpoint =
      action === 'check_status'
        ? `${providerUrl.replace(/\/$/, '')}/status/${encodeURIComponent(doc.track_id || '')}`
        : `${providerUrl.replace(/\/$/, '')}/transmit`;

    const payload =
      action === 'check_status'
        ? { track_id: doc.track_id, encf: doc.encf, ambiente: doc.ambiente }
        : {
            encf: doc.encf,
            ecf_type: doc.ecf_type,
            ambiente: doc.ambiente,
            is_rfce: doc.is_rfce,
            xml: doc.xml_unsigned,
          };

    const res = await fetch(endpoint, {
      method: action === 'check_status' ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(providerApiKey ? { Authorization: `Bearer ${providerApiKey}` } : {}),
      },
      ...(action === 'check_status' ? {} : { body: JSON.stringify(payload) }),
    });

    const responseJson = await res.json().catch(() => ({}));

    await supabase.from('ecf_transmission_logs').insert({
      ecf_document_id: doc.id,
      attempt_number: attemptNumber,
      action: action === 'check_status' ? 'check_status' : 'transmit',
      http_status: res.status,
      request_payload: action === 'check_status' ? null : doc.xml_unsigned,
      response_payload: responseJson,
      error_message: res.ok ? null : responseJson?.message || `HTTP ${res.status}`,
    });

    if (!res.ok) {
      return new Response(
        JSON.stringify({ error: responseJson?.message || `Error del proveedor (${res.status})`, document: doc }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const allowedStatuses = ['pendiente', 'en_proceso', 'aceptado', 'aceptado_condicional', 'rechazado'];
    const nextStatus = allowedStatuses.includes(responseJson.dgii_status)
      ? responseJson.dgii_status
      : doc.dgii_status;

    const { data: updatedDoc, error: updErr } = await supabase
      .from('ecf_documents')
      .update({
        dgii_status: nextStatus,
        track_id: responseJson.track_id ?? doc.track_id,
        security_code: responseJson.security_code ?? doc.security_code,
        xml_signed: responseJson.xml_signed ?? doc.xml_signed,
        signed_at: responseJson.signed_at ?? doc.signed_at,
        qr_url: responseJson.qr_url ?? doc.qr_url,
        dgii_messages: responseJson.messages ?? doc.dgii_messages,
        updated_at: new Date().toISOString(),
      })
      .eq('id', doc.id)
      .select('*')
      .single();

    if (updErr) throw updErr;

    return new Response(JSON.stringify({ document: updatedDoc }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Error interno' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
