export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const auth = req.headers.authorization;
  if (auth !== `Bearer ${process.env.BOT_API_KEY}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const payload = req.body;
  const conversationId = payload.conversation?.id;
  const userMessage = payload.messages?.map(m => m.content).join('\n') || 'Hola';

  try {
    const aiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [{ text: `Eres el asistente virtual de Prueba CRM. Responde de forma amable y breve al cliente: ${userMessage}` }]
          }]
        })
      }
    );
    const aiData = await aiResponse.json();
    const replyText = aiData.candidates?.[0]?.content?.parts?.[0]?.text || 'En un momento te atendemos.';

    await fetch(`${process.env.CRM_BASE_URL}/api/bot/messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.BOT_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        conversationId,
        content: replyText
      })
    });

    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
