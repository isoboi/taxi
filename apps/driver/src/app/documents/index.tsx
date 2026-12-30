import { useRouter } from 'expo-router';
import { DocumentsScreen } from '../../documents/documents-screen';

/** Документы из профиля: до одобрения этот же экран показан вместо вкладок. */
export default function Documents() {
  const router = useRouter();
  return <DocumentsScreen onBack={() => router.dismissTo('/profile')} />;
}
