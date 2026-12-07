# Firmware files (local only)

Put your own copy of the Arturia MiniFreak firmware here for local tests and
analysis. Nothing in this folder is committed (see the root `.gitignore`):
SuperFreaky never stores or redistributes Arturia firmware.

The MiniFreak V app downloads the update to `~/Downloads/minifreak__X_Y_Z.zip`.
Copy it here, for example as `fw/minifreak__5_0_1.zip`, and unzip it into
`fw/minifreak_5_0_1/` if you want the separate images.

```sh
node web/test/mf.test.mjs fw/minifreak__5_0_1.zip
python -m superfreaky info fw/minifreak_5_0_1
```
