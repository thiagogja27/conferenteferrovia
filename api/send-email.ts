import { validateSendEmailInput, sendEmailViaSmtp } from "../src/lib/email-server";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "25mb",
    },
  },
};

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version"
  );

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }

    const { smtp, email } = body || {};
    const validationError = validateSendEmailInput(smtp, email);
    if (validationError) {
      return res.status(400).json({ success: false, error: validationError });
    }

    const result = await sendEmailViaSmtp(smtp, email);
    return res.status(200).json({
      success: true,
      message: "E-mail enviado com sucesso.",
      ...result,
    });
  } catch (err: any) {
    console.error("Erro no handler /api/send-email:", err?.code || "", err?.message || err);
    return res.status(500).json({
      success: false,
      error: err?.userFacingMessage || err?.message || "Erro inesperado ao enviar o e-mail.",
    });
  }
}
