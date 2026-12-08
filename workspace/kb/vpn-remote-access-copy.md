# VPN and remote access

Owner: Network team. Applies to laptops issued by Northwind Labs.

## Connecting

The VPN client is GlobalConnect, installed on every company laptop. Open it, choose the gateway nearest to you (London, Pune or Austin) and sign in with your normal account and MFA. The connection is always-on: it reconnects by itself after sleep or a network change.

## Split tunnelling

Only traffic for internal systems goes through the VPN. Video calls and general web browsing use your local internet connection, which keeps calls smooth. Do not turn off the VPN to speed up a call; it is already excluded.

## Common errors

- **Error 809 or "gateway unreachable":** your network blocks the VPN port. Switch to the TCP 443 fallback in Settings > Advanced, or use a phone hotspot to test.
- **Error 691 or "authentication failed":** your password changed recently. Sign out of the client, wait 5 minutes for password sync, and sign in again.
- **Connected but internal sites do not load:** run "Repair DNS" from the client menu, then restart the browser.

## Travel and personal devices

Personal devices cannot connect to the VPN; use the virtual desktop (VDI) in a browser instead. When working from another country for more than 14 days, tell IT in advance, because some gateways block sign-ins from unexpected countries.
