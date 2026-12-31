// Supabase Edge Function: Sepay Webhook Receiver
// Deploy: supabase functions deploy sepay-webhook --no-verify-jwt

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// CORS headers
const corsHeaders = {
    'Access-Control-Allow-Origin': 'https://levanthoqnuk40.github.io',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sepay-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

Deno.serve(async (req: Request) => {
    // Handle CORS preflight
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders })
    }

    // Only accept POST
    if (req.method !== 'POST') {
        return new Response(
            JSON.stringify({ success: false, message: 'Method not allowed' }),
            { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
    }

    try {
        // ============================================
        // 1. Xác thực API Key
        // ============================================
        const apiKey = req.headers.get('Authorization') ||
            req.headers.get('x-sepay-key') ||
            new URL(req.url).searchParams.get('key')

        const expectedKey = Deno.env.get('SEPAY_WEBHOOK_SECRET')

        if (!expectedKey) {
            console.error('SEPAY_WEBHOOK_SECRET is not configured')
            return new Response(
                JSON.stringify({ success: false, message: 'Server configuration error' }),
                { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            )
        }

        if (apiKey !== expectedKey) {
            console.warn('Invalid API key received')
            return new Response(
                JSON.stringify({ success: false, message: 'Unauthorized' }),
                { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            )
        }

        // ============================================
        // 2. Parse Sepay webhook payload
        // ============================================
        const body = await req.json()
        console.log('Sepay webhook received, id:', body.id)

        // Validate required fields
        const {
            id,
            gateway,
            transactionDate,
            accountNumber,
            transferType,
            transferAmount,
            accumulated,
            content,        // Sepay gọi description là "content"
            referenceCode,
            description,    // Một số version gọi là description
        } = body

        if (!id || !transferAmount) {
            return new Response(
                JSON.stringify({ success: false, message: 'Missing required fields: id, transferAmount' }),
                { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
            )
        }

        // ============================================
        // 3. Insert vào Supabase (dùng service_role key)
        // ============================================
        const supabaseUrl = Deno.env.get('SUPABASE_URL')!
        const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

        const supabase = createClient(supabaseUrl, supabaseServiceKey)

        // SePay sends local Vietnam time without a zone in its standard payload.
        const timestamp = String(transactionDate || '').trim().replace(' ', 'T')
        const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp)
        const date = new Date(localTime ? timestamp + '+07:00' : timestamp)
        const amount = Number(transferAmount)
        if (!/^\d+$/.test(String(id)) || !Number.isFinite(amount) || amount <= 0) {
            return Response.json({ success: false, message: 'Invalid transaction' }, { status: 400, headers: corsHeaders })
        }

        const { data, error } = await supabase.rpc('receive_sepay_payment', {
            tx: {
                sepay_id: String(id),
                gateway: gateway || null,
                transaction_date: Number.isFinite(date.getTime()) ? date.toISOString() : null,
                account_number: accountNumber || null,
                transfer_type: String(transferType ||
                    (Number(body.creditAmount) > 0 ? 'in' : 'out')).toLowerCase(),
                transfer_amount: amount,
                accumulated: accumulated ?? null,
                description: String(content || '').trim() || description || null,
                reference_code: referenceCode || null,
                raw_payload: body,
            }
        })
        if (error || !data?.transaction_id) {
            console.error('SePay transaction rolled back', id, error?.code)
            return Response.json({ success: false, message: 'Transaction failed' }, { status: 500, headers: corsHeaders })
        }
        console.log('SePay reconciliation', id, data.result)
        return Response.json({ success: true, transaction_id: data.transaction_id }, { headers: corsHeaders })
    } catch {
        console.error('SePay webhook processing error')
        return Response.json({ success: false, message: 'Processing failed' }, { status: 500, headers: corsHeaders })
    }
})
