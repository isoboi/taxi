import { defineAnswerTask } from '@taxi/mobile/push';

defineAnswerTask({ app: 'passenger', apiUrl: process.env.EXPO_PUBLIC_API_URL });
