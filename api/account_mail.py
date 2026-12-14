"""Transactional account email. No tracking links, remote assets or code in the subject."""
from __future__ import annotations

import os
import smtplib
import ssl
from email.headerregistry import Address
from email.message import EmailMessage
from html import escape
from typing import Literal

from api.core.errors import Problem

Purpose = Literal["signup", "reset"]


def require_sender() -> None:
    if not all(os.getenv(key) for key in ("SMTP_HOST", "SMTP_FROM", "SMTP_USERNAME", "SMTP_PASSWORD")):
        raise Problem(503, "upstream_unavailable", "Account emails are currently unavailable. Please try again later.")


def account_message(recipient: str, code: str, purpose: Purpose) -> EmailMessage:
    signup = purpose == "signup"
    title = "Verify your email" if signup else "Reset your password"
    action = "finish creating your workspace" if signup else "choose a new password"
    notice = (
        "If you didn’t start this signup, you can ignore this email. No account has been created."
        if signup else "If you didn’t request a reset, you can ignore this email. Your password hasn’t changed."
    )
    message = EmailMessage()
    message["From"] = os.environ["SMTP_FROM"]
    message["To"] = Address(addr_spec=recipient)
    message["Subject"] = "Verify your RiskPredict email" if signup else "Reset your RiskPredict password"
    message.set_content(
        f"RiskPredict AI — {title}\n\nEnter {code} in RiskPredict to {action}. "
        f"The code expires in 15 minutes. Don’t share it with anyone.\n\n{notice}"
    )
    message.add_alternative(f"""<!doctype html>
<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title></head>
<body style="margin:0;background:#0f0f0f;color:#faf9f7;font-family:Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" bgcolor="#0f0f0f" cellspacing="0" cellpadding="0">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;text-align:left">
<tr><td style="color:#faf9f7;font-size:15px;letter-spacing:2px;font-weight:800;padding:0 0 25px">
<span style="color:#ff8a23;font-size:22px;vertical-align:middle">&#9673;</span>&nbsp; RISKPREDICT AI</td></tr>
<tr><td style="border-top:1px dashed #414141;padding:26px 0 20px">
<h1 style="font-size:32px;line-height:1.16;letter-spacing:-1.3px;margin:0 0 14px;color:#faf9f7">{title}</h1>
<p style="font-size:16px;line-height:24px;color:#ceccc8;margin:0">Enter this code in RiskPredict to {action}.</p>
</td></tr>
<tr><td align="center" bgcolor="#ffac3e" style="padding:34px 6px;border-radius:16px;color:#100e0b;
background-image:radial-gradient(ellipse at 24% 32%,#ffe3a0,#ffb138 52%,#ff6500 100%)">
<div dir="ltr" style="font:700 38px/48px 'Courier New',monospace;letter-spacing:6px;color:#100e0b">{escape(code)}</div>
<div style="font-size:14px;line-height:22px;margin-top:8px;color:#17100a">Expires in 15 minutes</div>
</td></tr>
<tr><td style="padding:20px 0 24px;font-size:15px;line-height:23px;color:#eee">Don’t share this code with anyone.</td></tr>
<tr><td style="border-top:1px dashed #414141;font-size:13px;line-height:20px;color:#aeada9;padding:20px 0">{notice}</td></tr>
</table></td></tr></table></body></html>""", subtype="html")
    return message


def send_account_code(recipient: str, code: str, purpose: Purpose) -> None:
    require_sender()
    try:
        message = account_message(recipient, code, purpose)
        with smtplib.SMTP_SSL(os.environ["SMTP_HOST"], 465, timeout=10, context=ssl.create_default_context()) as smtp:
            smtp.login(os.environ["SMTP_USERNAME"], os.environ["SMTP_PASSWORD"])
            smtp.send_message(message, to_addrs=[recipient])
    except (OSError, ValueError, smtplib.SMTPException) as exc:
        raise Problem(503, "upstream_unavailable", "We couldn’t send the code. Please try again shortly.") from exc
