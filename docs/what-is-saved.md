# Security

VocaKey saves on the device what it needs to work:

- your **Wi-Fi password**
- your **API key**, if you use your own speech service (one for each, if you
  saved more than one)

Whoever has the device has them too. So keep that in mind if you lose it, or
pass it on to someone else.

With the VocaKey server, your recordings go to vocakey.dev to be turned into
text. They are not kept there, and neither is the text.

## If you lose it

If you use your own speech service, go to its website, delete the API key, and
make a new one. The old key stops working, so nobody else can use it. If you
saved more than one service, do this for each of them. With the VocaKey
server, there is no key to delete.

You can change your Wi-Fi password too, to be sure.

## Before you give it away

Erase it first:

1. Open the settings page, as in
   [Change settings](getting-started.md#5-change-settings).
2. At the bottom of the page, tap **Erase stored credentials**. Tap it again
   to confirm.

The device forgets your Wi-Fi password, your API key and all your other
settings, and the computer it was paired with over Bluetooth.

## A tip

If you use your own speech service, make an API key just for VocaKey. Then
you can delete it whenever you like, and nothing else that you use stops
working. If the service lets you set a spending limit, set one.

**For developers:** how all of this works inside is in the
[security notes](security.md).
