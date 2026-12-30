import { defineAnswerTask } from '@taxi/mobile/push';

defineAnswerTask({ app: 'driver', apiUrl: process.env.EXPO_PUBLIC_API_URL });
