// Choosing a picture on a phone: take a photo or pick one from the library. It is drawn again as a JPEG of at most PICTURE_MAX_SIDE,
// which also leaves behind what a camera writes into a photo, such as where it was taken.
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { ActionSheetIOS, Alert, Platform } from "react-native";
import { PICTURE_MAX_BYTES, PICTURE_MAX_SIDE } from "../core/shared";
import { errorText } from "../core/notes";
import type { Picked } from "./picture-picker";
import { useSay } from "./status";

type Choice = { text: string; run: () => void; danger?: boolean };

/** The phone's own list of choices: a sheet on iOS, a dialog on Android. */
function choose(choices: Choice[]): void {
  if (Platform.OS === "ios") {
    ActionSheetIOS.showActionSheetWithOptions({
      options: [...choices.map((c) => c.text), "Cancel"], cancelButtonIndex: choices.length, destructiveButtonIndex: choices.flatMap((c, i) => (c.danger ? [i] : [])),
    }, (i) => choices[i]?.run());
    return;
  }
  // three buttons at most, and a tap beside the dialog cancels it
  Alert.alert("Photo", undefined, choices.map((c) => ({ text: c.text, onPress: c.run, style: c.danger ? "destructive" as const : undefined })), { cancelable: true });
}

async function shrink(a: ImagePicker.ImagePickerAsset): Promise<string> {
  const work = ImageManipulator.manipulate(a.uri);
  if (Math.max(a.width, a.height) > PICTURE_MAX_SIDE) work.resize(a.width >= a.height ? { width: PICTURE_MAX_SIDE } : { height: PICTURE_MAX_SIDE });
  return (await (await work.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.85 })).uri;
}

async function read(uri: string): Promise<Blob> {
  const blob = await (await fetch(uri)).blob();
  if (!blob.size) throw new Error("That photo could not be read.");
  if (blob.size > PICTURE_MAX_BYTES) throw new Error("That photo is still too big after shrinking.");
  return blob.type === "image/jpeg" ? blob : blob.slice(0, blob.size, "image/jpeg");
}

export function usePicturePicker(onPick: (p: Picked) => void, onRemove?: () => void) {
  const say = useSay();
  const get = async (from: "camera" | "library") => {
    try {
      if (from === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error("memr may not use the camera. You can allow it in the phone's settings.");
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false };
      const r = await (from === "camera" ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options));
      const a = r.canceled ? null : r.assets[0];
      if (!a) return;
      const uri = await shrink(a);
      onPick({ name: "Photo", uri, file: () => read(uri) });
    } catch (e) { say(errorText(e), true); }
  };
  const open = () => choose([
    { text: "Take a photo", run: () => void get("camera") },
    { text: "Choose from library", run: () => void get("library") },
    ...(onRemove ? [{ text: "Remove photo", danger: true, run: onRemove }] : []),
  ]);
  return { element: null, open };
}
