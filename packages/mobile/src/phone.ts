import { Linking } from 'react-native';

/** Открывает звонилку с номером. Звонит человек сам. */
export const callPhone = (phone: string): void =>
  void Linking.openURL(`tel:${phone}`).catch(() => undefined);
