import React, { useCallback } from 'react';
import UserBalancesSettings from './UserBalancesSettings';
import { useUserBalancesWidgetStore, UserBalancesDisplayType } from '../../store/userBalancesWidgetStore';

interface UserBalancesSettingsWrapperProps {
  widgetId: string;
}

const UserBalancesSettingsWrapper: React.FC<UserBalancesSettingsWrapperProps> = ({ widgetId }) => {
  const { getWidget, updateWidget } = useUserBalancesWidgetStore();
  
  const widget = getWidget(widgetId);
  const { showTotal, hideSmallAmounts, displayType, smallAmountThreshold, selectedAccountId, groupByAccount } = widget.settings;

  const handleShowTotalChange = useCallback((value: boolean) => {
    updateWidget(widgetId, { showTotal: value });
  }, [widgetId, updateWidget]);

  const handleHideSmallAmountsChange = useCallback((value: boolean) => {
    updateWidget(widgetId, { hideSmallAmounts: value });
  }, [widgetId, updateWidget]);

  const handleDisplayTypeChange = useCallback((value: UserBalancesDisplayType) => {
    updateWidget(widgetId, { displayType: value });
  }, [widgetId, updateWidget]);

  const handleSmallAmountThresholdChange = useCallback((value: number) => {
    updateWidget(widgetId, { smallAmountThreshold: value });
  }, [widgetId, updateWidget]);

  const handleAccountChange = useCallback((accountId: string) => {
    updateWidget(widgetId, { selectedAccountId: accountId });
  }, [widgetId, updateWidget]);

  const handleGroupByAccountChange = useCallback((value: boolean) => {
    updateWidget(widgetId, { groupByAccount: value });
  }, [widgetId, updateWidget]);

  return (
    <UserBalancesSettings
      showTotal={showTotal}
      hideSmallAmounts={hideSmallAmounts}
      displayType={displayType}
      smallAmountThreshold={smallAmountThreshold}
      selectedAccountId={selectedAccountId}
      groupByAccount={groupByAccount}
      onShowTotalChange={handleShowTotalChange}
      onHideSmallAmountsChange={handleHideSmallAmountsChange}
      onDisplayTypeChange={handleDisplayTypeChange}
      onSmallAmountThresholdChange={handleSmallAmountThresholdChange}
      onAccountChange={handleAccountChange}
      onGroupByAccountChange={handleGroupByAccountChange}
    />
  );
};

export default UserBalancesSettingsWrapper; 