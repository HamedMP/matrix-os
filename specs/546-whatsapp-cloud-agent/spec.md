
## Amendment (2795, 2026-12-08)

[Messaging v2 (ENG-769)](../2795-messaging-v2/spec.md) adds the `messaging_whatsapp_rabbit` kill switch (Q14) and EU/EEA Matrix-code linking (R-W3). When the switch is off, Matrix pauses admission, processing and delivery. To link from Settings, the user sends the code shown in Matrix from their declared WhatsApp number. Later layers cover voice notes, messaging first with templates and approval links.

People who message the WhatsApp number first can still open the Matrix link they receive, sign in and enter the six-digit code delivered in WhatsApp. See the [WhatsApp linking walkthrough](../../docs/dev/whatsapp-cloud-api.md#meta-setup-and-a-live-test).
