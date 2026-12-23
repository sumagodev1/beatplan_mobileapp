/**
 * PHASE10 §2.3 signature: a drawing pad (react-native-svg strokes) in a sheet with Clear and Done. Done captures the
 * pad view as a PNG through the signature adapter (react-native-view-shot; the mock returns a test PNG) and runs it
 * through the evidence pipeline (purpose VISIT_SIGNATURE / FORM_FILE). Landscape works: the pad fills the width.
 * With the mock adapters (Jest, simulated device) Done is allowed on an empty pad: the mock returns its test PNG.
 */
import { useRef, useState, type ComponentRef } from 'react';
import { PanResponder, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import type { NewFileRef } from '../core/fieldwork/files';
import type { CaptureRequest } from '../core/media/capture';
import { native } from '../core/native/registry';
import { Button, Row } from './components';
import { useCapture } from './fieldwork';
import { Sheet } from './forms/pickers';
import { font, radius, useTheme } from './theme';

type Pt = { x: number; y: number };
/** SVG path of one stroke (M first point, L the rest). Exported for tests. */
export function strokePath(points: readonly Pt[]): string {
  if (!points.length) return '';
  const [first, ...rest] = points;
  return `M${first!.x.toFixed(1)} ${first!.y.toFixed(1)}${rest.map((p) => ` L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')}`;
}

export function SignatureSheet({
  visible,
  onClose,
  onDone,
  request,
  title,
  testID,
}: {
  visible: boolean;
  onClose: () => void;
  onDone: (file: NewFileRef) => void;
  request: Omit<CaptureRequest, 'source' | 'signatureTarget'>;
  title: string;
  testID: string;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { capture, busy, sheet } = useCapture();
  const padRef = useRef<ComponentRef<typeof View>>(null);
  const [strokes, setStrokes] = useState<Pt[][]>([]);
  // Created once (lazy state). A touch starts a new stroke; moves extend the last one (no ref read during render).
  const [responder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // Simulator H6: a vertical stroke is never handed to a scroll view (the pad keeps the gesture to the end).
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (e) => {
        const pt = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
        setStrokes((all) => [...all, [pt]]);
      },
      onPanResponderMove: (e) => {
        const pt = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
        setStrokes((all) => (all.length ? [...all.slice(0, -1), [...all[all.length - 1]!, pt]] : [[pt]]));
      },
    }),
  );
  const empty = !strokes.length;
  const done = async () => {
    const f = await capture({ ...request, source: 'signature', signatureTarget: padRef.current });
    if (f) {
      setStrokes([]);
      onDone(f);
    }
  };
  return (
    <Sheet
      visible={visible}
      title={title}
      onClose={onClose}
      testID={testID}
      scrollEnabled={false}
      footer={
        <Row style={{ flexGrow: 1 }}>
          <Button
            testID={`${testID}-clear`}
            variant="secondary"
            title={t('signature.clear')}
            disabled={empty}
            onPress={() => setStrokes([])}
            style={{ flex: 1 }}
          />
          <Button
            testID={`${testID}-done`}
            title={t('signature.done')}
            disabled={empty && native().kind !== 'mock'}
            loading={busy}
            onPress={() => void done()}
            style={{ flex: 1 }}
          />
        </Row>
      }
    >
      <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('signature.hint')}</Text>
      <View
        ref={padRef}
        collapsable={false}
        testID={`${testID}-pad`}
        accessible
        accessibilityLabel={t('signature.pad')}
        {...responder.panHandlers}
        style={{ height: 220, borderRadius: radius.md, borderWidth: 1.5, borderColor: theme.border, backgroundColor: '#FFFFFF', overflow: 'hidden' }}
      >
        <Svg width="100%" height="100%">
          {strokes.map((s, i) => (
            <Path key={i} d={strokePath(s)} stroke="#111111" strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </Svg>
      </View>
      {sheet}
    </Sheet>
  );
}
