import { useErrorText } from '@taxi/mobile';
import { type DriverView, type VehicleInput, vehicleSchema } from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Field,
  Header,
  Screen,
  Sheet,
  Skeleton,
  Txt,
  useMessages,
} from '@taxi/ui';
import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';
import { fieldCode, isEditable, useDriver } from './use-driver';

export function VehicleScreen() {
  const { documents: t } = useMessages();
  const router = useRouter();
  const { view, setVehicle } = useDriver();
  // данных нет: причину и «Повторить» покажет список документов
  if (view.data ? !isEditable(view.data) : view.error) return <Redirect href="/" />;
  if (!view.data)
    return (
      <Screen header={<Header title={t.car} onBack={() => router.dismissTo('/')} />}>
        <Skeleton height={220} />
      </Screen>
    );
  return <VehicleForm driver={view.data} setVehicle={setVehicle} />;
}

interface FormProps {
  driver: DriverView;
  setVehicle: (vehicle: VehicleInput) => Promise<void>;
}

function VehicleForm({ driver, setVehicle }: FormProps) {
  const { documents: t } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  const [draft, setDraft] = useState(driver.vehicle ?? { plate: '', model: '', color: '' });
  const [wrong, setWrong] = useState<readonly unknown[]>([]);
  const [failure, setFailure] = useState<unknown>(null);
  const [asking, setAsking] = useState<VehicleInput | null>(null);
  const isTaken = fieldCode(failure, 'plate') === 'taken';

  const change = (part: Partial<VehicleInput>) => {
    setDraft({ ...draft, ...part });
    setWrong([]);
    setFailure(null);
  };
  const store = async (vehicle: VehicleInput) => {
    setFailure(null);
    try {
      await setVehicle(vehicle);
      router.dismissTo('/');
    } catch (error) {
      setFailure(error);
    } finally {
      setAsking(null);
    }
  };
  const save = () => {
    const parsed = vehicleSchema.safeParse(draft);
    if (!parsed.success) return setWrong(parsed.error.issues.map(({ path }) => path[0]));
    const { data } = parsed;
    const old = driver.vehicle;
    if (old?.plate === data.plate && old.model === data.model && old.color === data.color)
      return router.dismissTo('/');
    // DOC-4: проверенный водитель на время проверки теряет новые поездки
    if (driver.status === 'approved') return setAsking(data);
    return store(data);
  };
  return (
    <Screen
      header={<Header title={t.car} onBack={() => router.dismissTo('/')} />}
      banner={failure && !isTaken ? <Banner text={errorText(failure)} /> : undefined}
      footer={
        <BottomBar>
          <Button label={t.save} onPress={save} />
        </BottomBar>
      }
    >
      <Field
        label={t.plate}
        hint={t.plateHint}
        error={isTaken ? t.plateTaken : wrong.includes('plate') ? t.plateError : undefined}
        value={draft.plate}
        onChangeText={(plate) => change({ plate })}
        maxLength={20}
        autoCapitalize="characters"
        autoCorrect={false}
      />
      <Field
        label={t.model}
        hint={t.modelHint}
        error={wrong.includes('model') ? t.modelError : undefined}
        value={draft.model}
        onChangeText={(model) => change({ model })}
        maxLength={40}
        autoCorrect={false}
      />
      <Field
        label={t.color}
        hint={t.colorHint}
        error={wrong.includes('color') ? t.colorError : undefined}
        value={draft.color}
        onChangeText={(color) => change({ color })}
        maxLength={30}
      />
      <Sheet visible={asking !== null} title={t.changeTitle} onClose={() => setAsking(null)}>
        <Txt>{t.changeText}</Txt>
        {asking && <Button label={t.changeConfirm} onPress={() => store(asking)} />}
      </Sheet>
    </Screen>
  );
}
