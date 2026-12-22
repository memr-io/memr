// The phone app's frame (memr.io's phone/ has these as its layouts; a browser's is ui/Shell.tsx). The tabs are the first screen of one
// native stack, and everything opened from them goes on top: an entry pushes over the tabs with the system's transition and its back
// gesture, an editor rises as a page of its own, and small tasks (adding, the lanes shown, the namespaces) come up as sheets.
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, usePathname, useRouter } from "expo-router";
import { useMemo } from "react";
import { Platform } from "react-native";
import { useReadAgain } from "../core/again";
import { AppRoot } from "../ui/AppRoot";
import { PhoneApp } from "../ui/phone";
import { HeaderButton } from "../ui/PhoneScreen.native";
import { StatusProvider } from "../ui/status";
import { useTheme } from "../ui/theme";
import { Toast } from "./Toast";

// An address opened from outside (a reminder, a link) still has the tabs under it to go back to.
export const unstable_settings = { anchor: "(tabs)" };

export default function Root() {
  return <PhoneApp.Provider value><AppRoot><Frame /></AppRoot></PhoneApp.Provider>;
}

/** The same place twice on the stack is one place: opening it again brings it to the top, and a double tap opens it once. */
const byId = (name: string, params: Record<string, unknown>) => `${name}:${String(params.id ?? "")}`;

function Cancel() {
  const router = useRouter();
  return <HeaderButton action={{ label: "Cancel", onPress() {} }} onPress={() => router.back()} />;
}

function Frame() {
  const t = useTheme();
  useReadAgain(usePathname());
  const theme = useMemo(() => {
    const base = t.dark ? DarkTheme : DefaultTheme;
    return { ...base, colors: { ...base.colors, primary: t.accent, background: t.page, card: t.page, text: t.ink, border: t.grid } };
  }, [t]);
  const sheet = {
    presentation: "formSheet" as const, headerShown: false, sheetGrabberVisible: true, sheetCornerRadius: 20,
    contentStyle: { backgroundColor: t.raised },
  };
  // Cancel until the form has loaded and brings its own (iOS gives a page that rises no Back)
  const editor = { presentation: "modal" as const, gestureEnabled: false, headerBackVisible: false, headerLeft: () => <Cancel /> };
  return (
    <ThemeProvider value={theme}>
      <StatusProvider>
        <Stack screenOptions={{
          title: "",
          headerShadowVisible: false, headerBackButtonDisplayMode: "minimal", headerTintColor: t.accent, headerTitleStyle: { color: t.ink, fontSize: 17, fontWeight: "600" },
          headerStyle: { backgroundColor: t.page }, contentStyle: { backgroundColor: t.page },
          // Android's default for a push differs by version; this one reads as going deeper on all of them
          animation: Platform.OS === "android" ? "slide_from_right" : "default",
        }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} dangerouslySingular />
          {["entry/[id]/index", "event/[id]/index", "notes/[id]", "notes/entry/[id]"].map((name) => <Stack.Screen key={name} name={name} dangerouslySingular={byId} />)}
          {["entry/[id]/edit", "event/[id]/edit", "event/new"].map((name) => <Stack.Screen key={name} name={name} options={editor} dangerouslySingular={byId} />)}
          <Stack.Screen name="search" options={{ headerShown: false, animation: "fade" }} dangerouslySingular />
          <Stack.Screen name="add" options={{ ...sheet, sheetAllowedDetents: "fitToContents" }} dangerouslySingular />
          <Stack.Screen name="section-sheet/[id]" options={{ ...sheet, sheetAllowedDetents: "fitToContents" }} dangerouslySingular />
          <Stack.Screen name="namespaces" options={{ ...sheet, sheetAllowedDetents: "fitToContents" }} dangerouslySingular />
          {/* half the screen, not dimmed: the timeline behind changes as its lanes are switched */}
          <Stack.Screen name="timeline-options" options={{ ...sheet, sheetAllowedDetents: [0.5, 0.95], sheetLargestUndimmedDetentIndex: 0 }} dangerouslySingular />
        </Stack>
        <Toast />
      </StatusProvider>
    </ThemeProvider>
  );
}
