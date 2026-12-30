/** Phase 11 (emulator round on 230ef76): after a refused submit the first field with an error is shown and named. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo, ScrollView, View } from 'react-native';
import '../core/app';
import i18n from '../i18n';
import type { FormSchema } from '../core/forms/types';
import { Button, Choice, Screen, TextField } from '../ui/components';
import { FormRenderer } from '../ui/forms/FormRenderer';
import { ErrorAnchor, useFirstError } from '../ui/firstError';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined, router: {} }));
beforeAll(() => warmUpReactNative(), 30_000);

const schema = { fields: [
  { key: 'remark', type: 'text', labels: { en: 'Remark' }, required: true },
  { key: 'facings', type: 'number', labels: { en: 'Facings' }, required: true },
] } as unknown as FormSchema;
const otherwise = jest.fn();
let to: jest.SpyInstance;

function Form({ withForm = false }: { withForm?: boolean }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState(false);
  const first = useFirstError();
  const submit = () => {
    setErrors(reason ? {} : { reason: 'missing', outcome: 'missing' });
    setShown(withForm);
    first.show(otherwise);
  };
  return (
    <Screen testID="s" firstError={first} footer={<Button testID="submit" title="Submit" onPress={submit} />}>
      <TextField testID="reason" label="Reason *" value={reason} onChangeText={(v) => { setReason(v); setErrors({ outcome: errors.outcome! }); }} error={errors.reason} />
      <Choice label="Outcome" testIDPrefix="outcome" options={[]} value={null} onChange={() => undefined} error={errors.outcome} />
      {withForm ? <FormRenderer schema={schema} values={{}} showErrors={shown} today="2026-12-30" /> : null}
    </Screen>
  );
}

/** Where each view is on the screen (the test renderer has no layout): in the order the views are asked. */
function places(ys: number[]) {
  const asked = [...ys];
  return jest.spyOn(View.prototype as unknown as { measureInWindow: (cb: (x: number, y: number) => void) => void }, 'measureInWindow').mockImplementation((cb) => cb(0, asked.length ? asked.shift()! : 100));
}
/** Presses and waits until the search is over: it says the field, or does what the screen did before. A fixed time was too short on a busy machine. */
const press = async () => {
  const answers = () => jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls.length + otherwise.mock.calls.length;
  const before = answers();
  await act(async () => { fireEvent.press(screen.getByTestId('submit')); });
  await waitFor(() => expect(answers()).toBeGreaterThan(before), { timeout: 5000 });
  await act(async () => { await new Promise((r) => setTimeout(r, 150)); }); // a second, wrong answer after it would be seen
};

beforeEach(() => {
  otherwise.mockClear();
  jest.mocked(AccessibilityInfo.announceForAccessibility).mockClear(); // React Native's own test double keeps its calls
  to = jest.spyOn(ScrollView.prototype as unknown as { scrollTo: (o: unknown) => void }, 'scrollTo').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it('names the field beside the button; the name goes once it is corrected', async () => {
  render(<Form />);
  await press();
  expect(screen.getByTestId('s-first-error')).toHaveTextContent(i18n.t('forms.firstError', { field: 'Reason' }));
  await act(async () => { fireEvent.changeText(screen.getByTestId('reason'), 'x'); });
  expect(screen.queryByTestId('s-first-error')).toBeNull();
});

it('it is said each time, also for the same field again, and the line itself stays silent', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  render(<Form />);
  await press();
  await press();
  const text = i18n.t('forms.firstError', { field: 'Reason' });
  expect(say.mock.calls).toEqual([[text], [text]]);
  expect(screen.getByTestId('s-first-error').props.accessibilityLiveRegion).toBeUndefined();
});

it('a whole message (from the server) is shown and said as it is', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  function Refused() {
    const first = useFirstError();
    const [message, setMessage] = useState('');
    return (
      <Screen testID="s" firstError={first} footer={<Button testID="submit" title="Submit" onPress={() => { setMessage('The day is closed.'); first.show(); }} />}>
        <ErrorAnchor plain label={message} error={!!message}><View /></ErrorAnchor>
      </Screen>
    );
  }
  render(<Refused />);
  await press();
  expect(screen.getByTestId('s-first-error')).toHaveTextContent('The day is closed.');
  expect(say).toHaveBeenCalledWith('The day is closed.');
});

it('nothing is wrong: no name, the screen does what it did before', async () => {
  render(<Form />);
  await act(async () => { fireEvent.changeText(screen.getByTestId('reason'), 'x'); });
  await press();
  expect(screen.queryByTestId('s-first-error')).toBeNull();
  expect(otherwise).toHaveBeenCalledTimes(1);
});

it('the topmost field counts, not the first one noted', async () => {
  const spy = places([700, 300]);
  render(<Form />);
  await press();
  expect(spy).toHaveBeenCalled();
  expect(screen.getByTestId('s-first-error')).toHaveTextContent(i18n.t('forms.firstError', { field: 'Outcome' }));
  // the field at 300, the scroll view at 100, 12 of room above
  expect(to).toHaveBeenCalledWith({ y: 188, animated: true });
  expect(otherwise).not.toHaveBeenCalled();
});

it('a field of a published form is named by its own label, once', async () => {
  render(<Form withForm />);
  await act(async () => { fireEvent.changeText(screen.getByTestId('reason'), 'x'); });
  await press();
  expect(screen.getByTestId('s-first-error')).toHaveTextContent(i18n.t('forms.firstError', { field: 'Remark' }));
});
