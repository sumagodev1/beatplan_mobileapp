import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { MOCK_SCENARIO_KEY, MOCK_SCENARIOS, mockDeactivatedCustomers, mockDisabledModules, mockOutOfScopeCustomers, mockRevokedPermissions, mockSubscriptionActive, type MockScenario } from '../core/api/mockAuth';
import { CAPABILITIES } from '../core/authz';
import { ENTITY_MODULE } from '../core/modules';
import { useModuleName } from './moduleGate';
import { kv } from '../core/storage';
import { env } from '../config/env';
import { Body, Button, Card, Row } from './components';

/** Demo customer the dev tools move out of / back into the user's scope (§11.8.7 tombstones). */
const DEV_SCOPE_CUSTOMER = 'c-3';
/** On beats b-1 and b-3 with a visit planned today (§11.9.5 deactivation). */
const DEV_ACTIVE_CUSTOMER = 'c-1';

/**
 * Developer tools for the in-app mock server (EXPO_PUBLIC_API_MODE=mock ONLY — renders nothing live).
 * Simulates offline, version policy, and every auth/device state from PHASE2_CONTRACT.
 */
export function DevToolsPanel() {
  const { t } = useTranslation();
  const devOffline = useApp((s) => s.devOffline);
  const [scenario, setScenario] = useState<MockScenario | null>(null);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [subscription, setSubscription] = useState(true);
  const [revoked, setRevoked] = useState<string[]>([]);
  const [outOfScope, setOutOfScope] = useState<string[]>([]);
  const [deactivated, setDeactivated] = useState<string[]>([]);
  const moduleName = useModuleName();

  useEffect(() => {
    void mockDisabledModules(kv).then(setDisabled);
    void mockSubscriptionActive(kv).then(setSubscription);
    void mockRevokedPermissions(kv).then(setRevoked);
    void mockOutOfScopeCustomers(kv).then(setOutOfScope);
    void mockDeactivatedCustomers(kv).then(setDeactivated);
    kv.getItem(MOCK_SCENARIO_KEY).then((v) => setScenario((MOCK_SCENARIOS as readonly string[]).includes(v ?? '') ? (v as MockScenario) : null));
  }, []);

  if (env.apiMode !== 'mock') return null;

  async function toggleModule(key: string, on: boolean) {
    setDisabled((d) => (on ? d.filter((k) => k !== key) : [...d, key]));
    await actions.setMockModuleEnabled(key, on);
  }

  async function toggleSubscription(on: boolean) {
    setSubscription(on);
    await actions.setMockSubscriptionActive(on);
  }

  async function togglePermission(key: string, on: boolean) {
    setRevoked((r) => (on ? r.filter((k) => k !== key) : [...r, key]));
    await actions.setMockPermissionRevoked(key, !on);
  }

  async function toggleCustomerScope(id: string, inScope: boolean) {
    setOutOfScope((l) => (inScope ? l.filter((k) => k !== id) : [...l, id]));
    await actions.setMockCustomerOutOfScope(id, !inScope);
  }

  async function toggleCustomerActive(id: string, active: boolean) {
    setDeactivated((l) => (active ? l.filter((k) => k !== id) : [...l, id]));
    await actions.setMockCustomerDeactivated(id, !active);
  }

  async function pick(s: MockScenario | null) {
    setScenario(s);
    await actions.setMockScenario(s);
  }

  return (
    <Card testID="dev-tools">
      <Body style={{ fontWeight: '700' }}>{t('profile.devTools')}</Body>
      <Row>
        <Body style={{ flex: 1 }}>{t('profile.simulateOffline')}</Body>
        <Switch testID="toggle-offline" value={devOffline} onValueChange={(v) => actions.setDevOffline(v)} accessibilityLabel={t('profile.simulateOffline')} />
      </Row>
      <View style={{ gap: 8 }}>
        <Button testID="sim-force-update" variant="secondary" title={t('profile.simulateForceUpdate')} onPress={() => actions.setMockPolicy({ minimumSupportedBuild: env.buildNumber + 1, latestBuild: env.buildNumber + 1 })} />
        <Button testID="sim-recommended" variant="secondary" title={t('profile.simulateRecommended')} onPress={() => actions.setMockPolicy({ latestBuild: env.buildNumber + 1 })} />
        <Button testID="sim-maintenance" variant="secondary" title={t('profile.simulateMaintenance')} onPress={() => actions.setMockPolicy({ maintenanceMode: true })} />
        <Button testID="sim-reset" variant="ghost" title={t('profile.resetPolicy')} onPress={() => actions.setMockPolicy(null)} />
        <Button testID="sim-config-change" variant="secondary" title={t('profile.bumpConfig')} onPress={() => actions.bumpMockConfigVersion()} />
        <Button testID="sim-publish-config" variant="secondary" title={t('profile.publishConfig')} onPress={() => void actions.mockPublishConfigChange()} />
        <Button testID="sim-approval-elsewhere" variant="secondary" title={t('profile.approvalElsewhere')} onPress={() => void actions.mockDecideApprovalElsewhere()} />
        <Button testID="sim-approvals-reset" variant="ghost" title={t('profile.approvalsReset')} onPress={() => void actions.mockResetApprovals()} />
      </View>
      <Body style={{ fontWeight: '700' }}>{t('profile.devModules')}</Body>
      {[...new Set(Object.values(ENTITY_MODULE))].map((key) => (
        <Row key={key}>
          <Body style={{ flex: 1 }}>{moduleName(key)}</Body>
          <Switch
            testID={`toggle-module-${key}`}
            value={!disabled.includes(key)}
            onValueChange={(v) => toggleModule(key, v)}
            accessibilityLabel={t('profile.devModuleToggle', { module: moduleName(key) })}
          />
        </Row>
      ))}
      <Row>
        <Body style={{ flex: 1 }}>{t('profile.devSubscription')}</Body>
        <Switch testID="toggle-subscription" value={subscription} onValueChange={toggleSubscription} accessibilityLabel={t('profile.devSubscription')} />
      </Row>
      <Body style={{ fontWeight: '700' }}>{t('profile.devPermissions')}</Body>
      {[...new Set(Object.values(CAPABILITIES).flat())].map((key) => (
        <Row key={key}>
          <Body style={{ flex: 1, fontSize: 13 }}>{key}</Body>
          <Switch
            testID={`toggle-permission-${key}`}
            value={!revoked.includes(key)}
            onValueChange={(v) => togglePermission(key, v)}
            accessibilityLabel={t('profile.devPermissionToggle', { permission: key })}
          />
        </Row>
      ))}
      <Row>
        <Body style={{ flex: 1 }}>{t('profile.devCustomerInScope', { id: DEV_SCOPE_CUSTOMER })}</Body>
        <Switch
          testID="toggle-customer-scope"
          value={!outOfScope.includes(DEV_SCOPE_CUSTOMER)}
          onValueChange={(v) => toggleCustomerScope(DEV_SCOPE_CUSTOMER, v)}
          accessibilityLabel={t('profile.devCustomerInScope', { id: DEV_SCOPE_CUSTOMER })}
        />
      </Row>
      <Row>
        <Body style={{ flex: 1 }}>{t('profile.devCustomerActive', { id: DEV_ACTIVE_CUSTOMER })}</Body>
        <Switch
          testID="toggle-customer-active"
          value={!deactivated.includes(DEV_ACTIVE_CUSTOMER)}
          onValueChange={(v) => toggleCustomerActive(DEV_ACTIVE_CUSTOMER, v)}
          accessibilityLabel={t('profile.devCustomerActive', { id: DEV_ACTIVE_CUSTOMER })}
        />
      </Row>
      <Button testID="sim-reset-disclosure" variant="secondary" title={t('profile.devResetDisclosure')} onPress={() => actions.resetMockLocationDisclosure()} />
      <Body style={{ fontWeight: '700' }}>{t('profile.devStates')}</Body>
      {scenario ? <Body testID="sim-scenario-active" muted>{t('profile.scenarioActive', { name: t(`profile.scenario.${scenario}`) })}</Body> : null}
      <View style={{ gap: 8 }}>
        {MOCK_SCENARIOS.map((s) => (
          <Button key={s} testID={`sim-${s}`} variant={scenario === s ? 'primary' : 'secondary'} title={t(`profile.scenario.${s}`)} onPress={() => pick(s)} />
        ))}
        <Button testID="sim-clear-scenario" variant="ghost" title={t('profile.clearScenario')} onPress={() => pick(null)} />
        <Button testID="sim-reset-auth" variant="ghost" title={t('profile.resetMockAuth')} onPress={() => actions.resetMockAuth().then(() => setScenario(null))} />
      </View>
    </Card>
  );
}
