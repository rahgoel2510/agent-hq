# Incident priorities and L1/L2 escalation

Owner: Service Management Office. This is the reference for how support tickets are prioritised and escalated.

## Priority matrix

| Priority | Meaning | Response target | Resolution target |
| --- | --- | --- | --- |
| P1 | A business-critical service is down for many users | 15 minutes | 4 hours |
| P2 | Major degradation, or one critical user fully blocked | 30 minutes | 8 hours |
| P3 | One user or a small group affected, workaround exists | 4 hours | 3 working days |
| P4 | Request or question | 1 working day | 5 working days |

## L1 service desk

L1 handles requests and known issues with a documented fix: password resets, MFA re-enrolment, access requests, VPN errors, accessory orders and how-to questions. L1 must try the knowledge base first and record which article was used.

## When L1 escalates to L2

L1 escalates when any of these is true:

- there is no knowledge article for the issue, or the documented fix did not work;
- the ticket is P1 or P2;
- more than 3 users report the same symptom within 30 minutes (possible incident);
- the fix needs admin access to servers, networks or production systems.

The escalation note must include the symptoms, the steps already tried, the affected service and the time the problem started.

## L2 support

L2 engineers diagnose using logs, monitoring and recent changes. They link related tickets to one incident, run approved runbooks, and engage the owning team for anything outside the runbooks. P1 incidents always get a major incident manager and an update every 30 minutes.
