import { httpsCallable } from "firebase/functions";
import { functions } from "./firebase";

const key = "aizu:web-push-device";
export const defaultPushPreferences = {
  confirmed: true,
  cancelled: true,
  important: true,
  pollInitial: false,
  pollReminder: false,
  inquiryReply: false,
};
type Settings = {
  registered: boolean;
  available: boolean;
  preferences?: Partial<typeof defaultPushPreferences> | null;
};
export const configurePush = (data: Record<string, unknown>) =>
  httpsCallable<Record<string, unknown>, Settings>(
    functions, "configureWebPush",
  )(data);

export const localPushDevice = () => localStorage.getItem(key);

export function savePushDevice(deviceId: string) {
  localStorage.setItem(key, deviceId);
}

export async function detachWebPush() {
  const id = localPushDevice();
  if (id) await configurePush({ action: "remove", deviceId: id });
}
