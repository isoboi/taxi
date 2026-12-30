import { format } from '@taxi/i18n';
import { type AppConfig, type Shift, toTime } from '@taxi/shared';
import { fontStyle, Segmented, Stepper, TimeScale, Txt, useMessages } from '@taxi/ui';
import type { Plan } from '@taxi/mobile';

interface TimePickerProps {
  plan: Plan;
  config: AppConfig;
  shift: Shift;
  onChange: (part: { time?: number; shift?: Shift }) => void;
}

/** TIME-1: время и сдвиг. На экране 2а и в «Изменить время». */
export function TimePicker({ plan, config, shift, onChange }: TimePickerProps) {
  const { search: t } = useMessages();
  const [from, to] = [toTime(plan.window.start), toTime(plan.window.end)];
  return (
    <>
      <Stepper
        label={t.time}
        value={toTime(plan.time)}
        canLess={plan.time > plan.first}
        canMore={plan.time < plan.last}
        onLess={() => onChange({ time: plan.time - config.timeStepMin })}
        onMore={() => onChange({ time: plan.time + config.timeStepMin })}
      />
      <TimeScale
        start={config.dayStart}
        end={config.dayEnd}
        from={from}
        to={to}
        wish={toTime(plan.time)}
      />
      <Txt variant="label" color="muted">
        {t.shift}
      </Txt>
      <Segmented<Shift>
        label={t.shift}
        options={[
          { value: 'exact', label: t.exact },
          { value: 'min30', label: t.min30 },
          { value: 'min60', label: t.min60 },
          { value: 'any', label: t.any },
        ]}
        value={shift}
        onChange={(value) => onChange({ shift: value })}
      />
      <Txt variant="small">
        {from === to ? format(t.departAt, { time: from }) : format(t.departBetween, { from, to })}{' '}
        <Txt variant="small" style={{ fontFamily: fontStyle('heading').fontFamily }}>
          {t.wider}
        </Txt>
      </Txt>
    </>
  );
}
