import { defineModule, defineWidget } from '@profitmaker/module-sdk/v2';
import { solidWidget } from '@profitmaker/module-sdk/solid';
import { LiveListings } from './LiveListings';
import { LiveListingsSettings } from './LiveListingsSettings';
import { Stats } from './Stats';
import { Trends } from './Trends';
import './style.css';

/** The ListingAPIs widgets for the SolidJS terminal (module SDK 2). */
export default defineModule({
  id: 'listing',
  widgets: [
    defineWidget({
      type: 'listing.live',
      title: 'Live Listings',
      description: 'New exchange listings as they appear, with alerts',
      defaultSize: { width: 420, height: 420 },
      showGroupSelector: false,
      mount: solidWidget(LiveListings),
      settings: solidWidget(LiveListingsSettings),
    }),
    defineWidget({
      type: 'listing.trends',
      title: 'Listing Trends',
      description: 'The most listed tickers and the most active exchanges',
      defaultSize: { width: 380, height: 420 },
      showGroupSelector: false,
      mount: solidWidget(Trends),
    }),
    defineWidget({
      type: 'listing.stats',
      title: 'Listing Stats',
      description: 'Listing totals and recent activity',
      defaultSize: { width: 360, height: 300 },
      showGroupSelector: false,
      mount: solidWidget(Stats),
    }),
  ],
});
