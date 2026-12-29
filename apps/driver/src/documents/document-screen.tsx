import { useCalendar, useErrorText } from '@taxi/mobile';
import {
  addDays,
  DATED_DOCUMENTS,
  type DocumentType,
  documentTypeSchema,
  type DriverDocumentView,
  serviceDay,
} from '@taxi/shared';
import { radius, space } from '@taxi/tokens';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Field,
  Header,
  Screen,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { Camera as CameraAccess } from 'expo-camera';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Image, Linking, StyleSheet, View } from 'react-native';
import { Camera } from './camera';
import { forgetPhotos, pickPhoto, shrink } from './photo';
import { useDateText } from './use-date-text';
import { fieldCode, isEditable, useDriver } from './use-driver';

/** Паспорт выдают на 10 лет, у прав бывает больше. */
const LONGEST_TERM_DAYS = 20 * 366;

const isDated = (type: DocumentType) => DATED_DOCUMENTS.some((one) => one === type);

/** Съёмка одного документа: снять, посмотреть, указать срок, отправить. */
export function DocumentScreen() {
  const type = documentTypeSchema.safeParse(useLocalSearchParams().type);
  const { documents: t } = useMessages();
  const router = useRouter();
  const { view, upload } = useDriver();
  if (!type.success || (view.data ? !isEditable(view.data) : view.error))
    return <Redirect href="/" />;
  const current = view.data?.documents.find((one) => one.type === type.data);
  if (!current)
    return (
      <Screen header={<Header title={t[type.data]} onBack={() => router.dismissTo('/')} />}>
        <Skeleton height={220} />
      </Screen>
    );
  return <DocumentForm current={current} upload={upload} />;
}

interface FormProps {
  current: DriverDocumentView;
  upload: ReturnType<typeof useDriver>['upload'];
}
type Notice = { text: string; toSettings?: boolean };

function DocumentForm({ current, upload }: FormProps) {
  const { type } = current;
  const { documents: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const dateText = useDateText();
  const today = serviceDay(new Date());
  const [shooting, setShooting] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [number, setNumber] = useState(current.number ?? '');
  // меняют просроченный: старый срок не подставляем
  const [expiresAt, setExpiresAt] = useState(
    current.expiresAt && current.expiresAt >= today && current.status !== 'approved'
      ? current.expiresAt
      : null,
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const calendar = useCalendar({
    value: expiresAt ?? today,
    first: today,
    last: addDays(today, LONGEST_TERM_DAYS),
    onPick: setExpiresAt,
    isFar: true,
  });
  useEffect(() => forgetPhotos, []);

  const hint = {
    passport: t.hintPassport,
    driver_license: t.hintLicense,
    taxi_license: t.hintLicense,
    vehicle_docs: t.hintVehicleDocs,
    selfie: t.hintSelfie,
    vehicle_photo: t.hintVehiclePhoto,
  }[type];
  const closeCamera = useCallback(() => setShooting(false), []);

  // кнопкам съёмки Promise не отдаём: на них появилось бы «Отправляем…»
  const openCamera = async () => {
    setNotice(null);
    const { granted } = await CameraAccess.requestCameraPermissionsAsync();
    if (granted) setShooting(true);
    else setNotice({ text: t.cameraDenied, toSettings: true });
  };
  const use = async (uri: string) => {
    setShooting(false);
    setPreparing(true);
    try {
      setPhoto(await shrink(uri));
    } catch {
      setNotice({ text: t.badPhoto });
    } finally {
      setPreparing(false);
    }
  };
  const openGallery = async () => {
    setNotice(null);
    try {
      const uri = await pickPhoto();
      if (uri) await use(uri);
    } catch {
      setNotice({ text: t.badPhoto });
    }
  };
  const send = async (uri: string) => {
    setNotice(null);
    try {
      await upload({
        type,
        uri,
        ...(hasDetails && number.trim() && { number: number.trim() }),
        ...(hasDetails && expiresAt && { expiresAt }),
      });
      router.dismissTo('/');
    } catch (error) {
      if (fieldCode(error, 'file')) {
        setPhoto(null);
        setNotice({ text: t.badPhoto });
      } else setNotice({ text: errorText(error) });
    }
  };
  // у селфи и фото машины нет ни номера, ни срока (DOC-3)
  const hasDetails = isDated(type) || type === 'vehicle_docs';
  const lacksDate = isDated(type) && !expiresAt;

  if (shooting)
    return (
      <Camera
        type={type}
        hint={hint}
        onShot={use}
        onClose={closeCamera}
        onFail={() => {
          setShooting(false);
          setNotice({ text: t.cameraFailed });
        }}
      />
    );
  return (
    <Screen
      header={<Header title={t[type]} onBack={() => router.dismissTo('/')} />}
      banner={
        notice && (
          <Banner
            text={notice.text}
            {...(notice.toSettings && {
              action: { label: t.openSettings, onPress: () => Linking.openSettings() },
            })}
          />
        )
      }
      footer={
        <BottomBar>
          {photo ? (
            <>
              {lacksDate && (
                <Txt variant="small" color="muted">
                  {t.needDate}
                </Txt>
              )}
              <Button label={t.send} disabled={lacksDate} onPress={() => send(photo)} />
            </>
          ) : (
            <Button label={t.shoot} disabled={preparing} onPress={() => void openCamera()} />
          )}
        </BottomBar>
      }
    >
      {current.reason && !photo && <Banner text={current.reason} />}
      {preparing ? (
        <Skeleton height={260} />
      ) : photo ? (
        <>
          <Image
            source={{ uri: photo }}
            accessibilityLabel={t.photo}
            resizeMode="contain"
            style={styles.photo}
          />
          <Txt color="muted">{t.check}</Txt>
        </>
      ) : (
        <Card>
          <Txt>{hint}</Txt>
        </Card>
      )}
      {photo && <Button variant="secondary" label={t.retake} onPress={() => void openCamera()} />}
      {/* селфи из галереи могло быть чужим */}
      {type !== 'selfie' && (
        <Button
          variant="text"
          label={t.gallery}
          disabled={preparing}
          onPress={() => void openGallery()}
        />
      )}
      {photo && hasDetails && (
        <Card>
          <View style={styles.date}>
            <Txt variant="label" color="muted">
              {isDated(type) ? t.expiresAt : `${t.expiresAt}. ${t.optional}`}
            </Txt>
            <Button
              variant="secondary"
              label={expiresAt ? dateText(expiresAt) : t.pickDate}
              onPress={calendar.open}
            />
          </View>
          <Field
            label={t.number}
            hint={t.optional}
            value={number}
            onChangeText={setNumber}
            maxLength={30}
            autoCapitalize="characters"
            autoCorrect={false}
          />
        </Card>
      )}
      {calendar.element}
    </Screen>
  );
}

const styles = StyleSheet.create({
  photo: { width: '100%', height: 260, borderRadius: radius.card },
  date: { gap: space.xs },
});
