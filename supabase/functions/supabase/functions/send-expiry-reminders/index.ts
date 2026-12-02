
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const cronSecret = Deno.env.get("CRON_SECRET");
    const suppliedSecret = req.headers.get("x-cron-secret");

    if (!cronSecret || suppliedSecret !== cronSecret) {
      return new Response("Unauthorized", { status: 401 });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const resendKey = Deno.env.get("RESEND_API_KEY")!;

    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };

    const results = [];

    for (const days of [30, 7, 1]) {
      const target = new Date();
      target.setUTCDate(target.getUTCDate() + days);
      const expiryDate = target.toISOString().slice(0, 10);

      const docsResponse = await fetch(
        `${supabaseUrl}/rest/v1/locker_documents?select=id,user_id,document_name,expiry_date&expiry_date=eq.${expiryDate}`,
        { headers }
      );

      if (!docsResponse.ok) {
        throw new Error("Could not fetch documents");
      }

      const documents = await docsResponse.json();

      for (const doc of documents) {
        const logResponse = await fetch(
          `${supabaseUrl}/rest/v1/expiry_reminder_log?select=id&document_id=eq.${doc.id}&reminder_days=eq.${days}`,
          { headers }
        );

        if (!logResponse.ok) {
          throw new Error("Could not check reminder history");
        }

        const previous = await logResponse.json();

        if (previous.length > 0) continue;

        const userResponse = await fetch(
          `${supabaseUrl}/auth/v1/admin/users/${doc.user_id}`,
          { headers }
        );

        if (!userResponse.ok) {
          throw new Error("Could not find document owner");
        }

        const user = await userResponse.json();
        const email = user.email;

        if (!email) continue;

        const emailResponse = await fetch(
          "https://api.resend.com/emails",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${resendKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: "MyLife Locker <onboarding@resend.dev>",
              to: [email],
              subject: `Document expiry reminder: ${doc.document_name}`,
              text:
                `Hello,\n\nYour document "${doc.document_name}" ` +
                `will expire in ${days} days, on ${doc.expiry_date}.\n\n` +
                `Please renew or update your document in MyLife Locker.\n\n` +
                `Regards,\nMyLife Locker Team`,
            }),
          }
        );

        if (!emailResponse.ok) {
          const error = await emailResponse.text();
          throw new Error(`Email sending failed: ${error}`);
        }

        const saveResponse = await fetch(
          `${supabaseUrl}/rest/v1/expiry_reminder_log`,
          {
            method: "POST",
            headers: {
              ...headers,
              Prefer: "return=minimal",
            },
            body: JSON.stringify({
              document_id: doc.id,
              reminder_days: days,
            }),
          }
        );

        if (!saveResponse.ok) {
          throw new Error("Could not save reminder history");
        }

        results.push({
          document: doc.document_name,
          days,
          status: "sent",
        });
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        sent: results.length,
        results,
      }),
      {
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({ error: String(error) }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }
});
