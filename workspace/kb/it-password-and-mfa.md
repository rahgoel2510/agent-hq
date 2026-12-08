# Password and MFA guide

Applies to: all Northwind Labs employees and contractors. Owner: IT Service Desk.

## Password rules

Passwords must be at least 14 characters and are checked against a list of breached passwords. They no longer expire on a schedule; you only change your password when the service desk or the security team asks you to, or when you think it has been exposed. You cannot reuse any of your last 10 passwords.

## Self-service password reset

1. Go to the self-service portal at https://reset.northwind-labs.example.
2. Verify your identity with your registered MFA method (Authenticator app push or a hardware key).
3. Choose a new password. It syncs to email, VPN and the laptop login within 5 minutes.

If you are locked out after 5 failed attempts, the account unlocks automatically after 15 minutes. The service desk can unlock it sooner after verifying you on a video call.

## Multi-factor authentication (MFA)

MFA is required for every sign-in from outside the office network. Supported methods are the Microsoft Authenticator app and FIDO2 hardware keys. SMS codes are not allowed because they can be intercepted through SIM swapping.

### Lost or new phone

If you get a new phone, sign in on the old one first and move the Authenticator account. If the old phone is lost, raise a ticket with category "MFA re-enrolment". The service desk verifies you on a video call with your photo ID, removes the old method, and sends a one-time enrolment link valid for 24 hours.

## Shared and service accounts

Shared accounts are not allowed for people. Service accounts are owned by a named team, store their secrets in the vault, and rotate them every 90 days.
