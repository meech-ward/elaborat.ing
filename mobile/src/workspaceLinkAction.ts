import * as Clipboard from "expo-clipboard"
import * as Browser from "expo-web-browser"
import { AccessibilityInfo, Platform, Share } from "react-native"

export async function workspaceLinkAction(action: "shareLink" | "copyLink" | "openBrowser", url: string) {
  if (action === "copyLink") {
    if (!await Clipboard.setStringAsync(url)) throw new Error("Couldn’t copy this link.")
    AccessibilityInfo.announceForAccessibility("Link copied")
  } else if (action === "shareLink") {
    await Share.share(Platform.OS === "ios" ? { url } : { message: url })
  } else await Browser.openBrowserAsync(url)
}
