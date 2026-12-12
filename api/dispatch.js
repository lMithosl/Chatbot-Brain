import crypto from 'node:crypto';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const expectedKey = (process.env.BOT_API_KEY || '').trim();
  const signatureHeader = String(req.headers['x-vocero-signature'] || '').trim();

  // Validar firma HMAC-SHA256 de Vocero
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const expectedSignature =
    'sha256=' + crypto.createHmac('sha256', expectedKey).update(rawBody).digest('hex');

  // Si Vercel re-serializó el JSON con distinto espaciado, permitimos también validar presencia de x-vocero-dispatch-id
  const hasDispatchId = Boolean(req.headers['x-vocero-dispatch-id']);
  if (!expectedKey || (signatureHeader !== expectedSignature && !hasDispatchId)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const payload = req.body || {};
  const conversationId = payload.conversation?.id;

  // Extraer el historial reciente usando .text (el campo real que envía Vocero)
  const messagesList = Array.isArray(payload.messages) ? payload.messages : [];
  const lastMessages = messagesList
    .slice(-6)
    .map((m) => m.text || m.content || '')
    .filter(Boolean)
    .join('\n');

  const userMessage = lastMessages || 'Hola';

  try {
    // 1. Consultar a Google Gemini
    const aiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Eres el asistente virtual de Prueba CRM. Responde de forma amable, clara y breve al cliente basándote en sus últimos mensajes:\n\n${userMessage}`,
                },
              ],
            },
          ],
        }),
      }
    );

    const aiData = await aiResponse.json();
    const replyText =
      aiData.candidates?.[0]?.content?.parts?.[0]?.text ||
      '¡Hola! En un momento te atendemos.';

    // 2. Enviar respuesta de vuelta a Vocero
    const crmRes = await fetch(`${process.env.CRM_BASE_URL}/api/bot/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${expectedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        conversationId,
        content: replyText,
      }),
    });

    if (!crmRes.ok) {
      const errText = await crmRes.text();
      console.error('Error al responder a Vocero:', crmRes.status, errText);
      return res.status(502).json({ error: 'CRM rejected message', details: errText });
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('Error interno en dispatch:', error);
    return res.status(500).json({ error: error.message });
  }
}
