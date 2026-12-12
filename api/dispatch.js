import crypto from 'node:crypto';

const PACE_DELAY_MS = Number(process.env.PACE_DELAY_MS || 4000);
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 14000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const expectedKey = (process.env.BOT_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const signatureHeader = String(req.headers['x-vocero-signature'] || '').trim();

  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const expectedSignature =
    'sha256=' + crypto.createHmac('sha256', expectedKey).update(rawBody).digest('hex');

  const hasDispatchId = Boolean(req.headers['x-vocero-dispatch-id']);
  if (!expectedKey || (signatureHeader !== expectedSignature && !hasDispatchId)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const payload = req.body || {};
  const conversationId = payload.conversation?.id;
  const contactName = payload.contact?.displayName || '';

  const messagesList = Array.isArray(payload.messages) ? payload.messages : [];
  const formattedHistory = messagesList
    .slice(-8)
    .map((m) => {
      const role = m.direction === 'outbound' || m.fromMe ? 'Asistente' : 'Cliente';
      return `${role}: ${m.text || m.content || ''}`;
    })
    .filter(Boolean)
    .join('\n');

  const systemInstruction = [
    'Eres un asistente virtual amable, claro y resolutivo de WhatsApp.',
    contactName ? `El nombre del cliente es ${contactName}.` : '',
    'Responde siempre en español de forma breve y natural.',
    'Da seguimiento al contexto de la conversación y al final ofrece 2 o 3 opciones concretas o una pregunta guía para avanzar (por ejemplo: información de servicios/productos, precios/cotización o hablar con un asesor).',
    'No inventes precios, políticas ni datos que no estén en la conversación.'
  ]
    .filter(Boolean)
    .join(' ');

  let replyText =
    '¡Hola! ¿En qué te puedo ayudar hoy? 1) Información general, 2) Cotización o precios, 3) Hablar con un asesor.';

  try {
    if (!geminiKey) {
      console.error('Falta GEMINI_API_KEY en chatbot-brain');
    } else {
      if (PACE_DELAY_MS > 0) {
        await sleep(PACE_DELAY_MS);
      }

      const aiResponse = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: systemInstruction }],
            },
            contents: [
              {
                role: 'user',
                parts: [{ text: formattedHistory || 'Hola' }],
              },
            ],
          }),
        }
      );

      const aiData = await aiResponse.json();
      if (!aiResponse.ok) {
        console.error('Error de Gemini API:', aiResponse.status, JSON.stringify(aiData));
      } else {
        const generated = aiData.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (generated) {
          replyText = generated;
        } else {
          console.warn('Gemini respondió sin texto:', JSON.stringify(aiData));
        }
      }
    }

    const crmRes = await fetch(`${process.env.CRM_BASE_URL}/api/bot/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${expectedKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        conversationId,
        text: replyText,
      }),
    });

    if (!crmRes.ok) {
      const errText = await crmRes.text();
      console.error('Error al responder a Vocero:', crmRes.status, errText);
      return res.status(502).json({ error: 'CRM rejected message', details: errText });
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      console.error('Timeout al consultar Gemini o responder al CRM:', error.message);
    } else {
      console.error('Error interno en dispatch:', error);
    }
    return res.status(500).json({ error: error.message });
  }
}
