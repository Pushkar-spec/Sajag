# Install the Sajag iOS app on your iPhone from Windows (free Apple ID, no Mac)

This is for the experimental iPhone TrueDepth build (`docs/IPHONE_TRUEDEPTH.md`). It uses only
free tools and a free Apple ID. Nothing here costs money.

## 1. How it works, and what does not work

1. GitHub Actions builds the app on a macOS runner and uploads **`Sajag-unsigned.ipa`**
   (`.github/workflows/ios-build.yml`).
2. **An unsigned .ipa cannot be installed on an iPhone.** iOS only runs apps signed with a
   certificate and a provisioning profile that names your device.
3. **Sideloadly** on your Windows PC signs that .ipa with your own Apple ID (a free "Personal Team"
   development certificate and a 7-day provisioning profile for your iPhone) and installs it over USB.

### Why the GitHub build is not signed (signing investigation)

* A free Apple ID cannot sign in CI. Its development certificate, private key and provisioning
  profile are created on demand by Xcode or a sideloading tool that is signed in to the Apple ID,
  for a device that is connected and registered at that moment. They expire after 7 days.
* The automated, headless signing route (App Store Connect API keys, distribution certificates,
  ad-hoc or TestFlight profiles) needs the paid Apple Developer Program. We are not buying it.
* So the workflow uses **no** certificates, profiles or GitHub secrets, and none were created.
  Do not paste your Apple ID or password into GitHub secrets for this; it would not help, and it
  would put your account at risk.

If the team ever joins the paid programme, the secure route would be: create an App Store Connect
API key (role: Developer) and an Apple Development or Distribution certificate, store the key, the
certificate as base64 `.p12`, its password and the profile as **GitHub environment secrets** behind
a protected environment with required reviewers, import them into a temporary keychain in the
job, and delete the keychain at the end. Not needed for the free route below.

## 2. What you need

* A Windows 10 or 11 PC and the iPhone's USB cable.
* An iPhone with Face ID (iPhone X or later, not an SE), iOS 15 or later. TrueDepth needs Face ID
  hardware; on other iPhones the app still runs in camera mode.
* A free Apple ID. **Recommended: create a separate Apple ID just for sideloading.** Sideloadly is
  third-party software and asks for the Apple ID password; a separate ID keeps your main account
  (photos, payments, iCloud) out of it. Two-factor codes still work.
* The `Sajag-unsigned.ipa` file (step 3).

## 3. Get the .ipa from GitHub

The workflow runs after the branch `feature/iphone-truedepth-integration` is pushed (only with
Patil's go-ahead) and when later pushes change `app/`.

1. Sign in to GitHub, open the repository › **Actions** › **iOS build (unsigned IPA)**.
2. Open the newest run with a green tick. At the bottom, under **Artifacts**, download
   `sajag-ios-unsigned-<number>` (a .zip; artifacts are kept 14 days).
3. Right-click the .zip › **Extract All**. Inside is `Sajag-unsigned.ipa` and `BUILD-INFO.txt`.

## 4. Install the Apple drivers and Sideloadly on Windows

1. **Remove the Microsoft Store versions** of iTunes and iCloud if you have them (Settings › Apps ›
   Installed apps › iTunes / iCloud › Uninstall). Sideloadly states it needs the **web
   (non-Store) versions**.
2. Install **iTunes** and **iCloud** from the links on Sideloadly's download page
   (https://sideloadly.io), not from the Microsoft Store. Restart the PC.
3. Download **Sideloadly** for Windows from https://sideloadly.io only (not from mirrors) and
   install it.

## 5. Connect the iPhone

1. Unlock the iPhone and connect it by USB.
2. On the iPhone, tap **Trust** on "Trust This Computer?" and enter your passcode.
3. Open iTunes once and check that it shows the iPhone (then you can close iTunes).

## 6. Sign and install with Sideloadly

1. Open Sideloadly. In **iDevice**, pick your iPhone.
2. In **Apple account**, type the Apple ID you chose in §2.
3. Drag `Sajag-unsigned.ipa` onto the IPA box (or click it and browse).
4. Leave the advanced options at their defaults. Only if Sideloadly reports that the App ID or
   bundle identifier is not available, set a unique bundle ID in the advanced options, for example
   `in.sajag.app.patil`.
5. Click **Start**. Enter the Apple ID password, and the two-factor code if asked. Wait for "Done".

## 7. First launch on the iPhone

1. **Trust the developer:** Settings › General › **VPN & Device Management** › under *Developer
   App* tap your Apple ID › **Trust**.
2. **Developer Mode (iOS 16 and later):** Settings › Privacy & Security › **Developer Mode** › On,
   restart, then confirm **Turn On**. (The switch appears once a development-signed app is installed.)
3. Open **Sajag**. Allow Camera, Motion and Location when asked.
4. Home › Settings › **Face sensor** › *iPhone TrueDepth* (only shown on Face ID iPhones). Turn on
   *Show debug values* if you want the raw numbers. Then follow the parked test plan in
   `docs/IPHONE_TRUEDEPTH.md` §6–§7. Never test while driving.

## 8. The 7-day limit, and other free-account limits

* **Apps signed with a free Apple ID stop opening 7 days after signing** (the free provisioning
  profile expires). Your data inside the app is kept as long as you do not delete the app.
* **To renew:** connect the iPhone and run Sideloadly again with the same .ipa and the same Apple
  ID; it installs over the old copy. Do **not** delete the app first, or its trips and calibration
  are lost. Sideloadly also offers automatic refresh from the PC (the PC must be on and the
  iPhone reachable); renewing by hand once a week is the simple, reliable way.
* A free Apple ID can have only **3 sideloaded apps active on a device** at once, and Apple limits
  how many **new App IDs** it can create per week (about 10). Re-signing the same bundle ID does
  not use a new one; changing the bundle ID does.
* A free account can register only a few devices (3) per week.
* If a new build is published, download the new .ipa and install it the same way (same bundle ID,
  installs over the old one).

## 9. Troubleshooting

| Problem | Fix |
| :--- | :--- |
| Sideloadly does not see the iPhone | Unlock it, re-plug the cable, tap Trust again; make sure iTunes is the web version and shows the phone. |
| "Untrusted Developer" when opening the app | §7 step 1. |
| App opens and closes at once | Developer Mode (§7 step 2), or the 7 days have passed (§8). |
| "Maximum App ID limit" | Wait a few days, or reuse the bundle ID you used before. |
| Apple ID sign-in fails | Use the two-factor code; check the Apple ID works at appleid.apple.com. |
| Face sensor option missing | The iPhone has no Face ID, or the app was built before the TrueDepth change. |
