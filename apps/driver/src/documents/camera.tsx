import type { DocumentType } from '@taxi/shared';
import { radius, space } from '@taxi/tokens';
import { IconButton, Txt, useColors, useMessages } from '@taxi/ui';
import { CameraView } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface CameraProps {
  type: DocumentType;
  hint: string;
  onShot: (uri: string) => void;
  onClose: () => void;
  onFail: () => void;
}

/** Рамка только подсказывает, как держать телефон: снимок уходит целиком. */
const frames = { selfie: 3 / 4, vehicle_photo: 4 / 3, paper: 1.45 };

export function Camera({ type, hint, onShot, onClose, onFail }: CameraProps) {
  const { documents: t, ui } = useMessages();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const isSelfie = type === 'selfie';

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => listener.remove();
  }, [onClose]);

  const shoot = async () => {
    setBusy(true);
    try {
      const picture = await camera.current?.takePictureAsync({ quality: 1 });
      if (picture) onShot(picture.uri);
    } catch {
      onFail();
    }
  };
  const aspectRatio = frames[isSelfie || type === 'vehicle_photo' ? type : 'paper'];
  return (
    <View style={styles.screen}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing={isSelfie ? 'front' : 'back'}
        flash={isSelfie ? 'off' : 'auto'}
        onCameraReady={() => setReady(true)}
        onMountError={onFail}
      />
      <View style={[styles.top, { paddingTop: insets.top + space.md }]}>
        <IconButton icon="close" label={ui.close} onPress={onClose} />
        <View style={[styles.hint, { backgroundColor: colors.card }]}>
          <Txt variant="strong">{hint}</Txt>
        </View>
      </View>
      <View style={styles.middle} pointerEvents="none">
        <View
          style={[
            styles.frame,
            { aspectRatio, borderColor: colors.accent },
            isSelfie && styles.face,
          ]}
        />
      </View>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + space.xl }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.shutter}
          accessibilityState={{ disabled: !ready || busy, busy }}
          disabled={!ready || busy}
          onPress={shoot}
          style={({ pressed }) => [
            styles.shutter,
            { backgroundColor: colors.accent, borderColor: colors.onHeader },
            (pressed || !ready) && styles.pressed,
          ]}
        >
          {busy && <ActivityIndicator color={colors.onAccent} />}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  top: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg },
  hint: { flex: 1, borderRadius: radius.small, padding: space.md },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg },
  frame: { width: '100%', maxHeight: '100%', borderWidth: 3, borderRadius: radius.card },
  face: { width: '75%', borderRadius: 999 },
  bottom: { alignItems: 'center' },
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
});
