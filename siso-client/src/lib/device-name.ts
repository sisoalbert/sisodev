import * as Device from 'expo-device';
import { Platform } from 'react-native';

/**
 * Tells the server which phone model a session is on, for Profile → Connections. Only the model
 * ("iPhone 15 Pro"), never the name the owner gave the phone. Browsers send nothing: the server
 * reads their User-Agent, and CORS does not allow the header.
 */
export function deviceHeaders(): Record<string, string> {
  if (Platform.OS === 'web') return {};
  const model = Device.modelName;
  return model ? { 'X-Device-Name': encodeURIComponent(model) } : {};
}
