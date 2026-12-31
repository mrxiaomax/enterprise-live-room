import type { LiveColumnItem, LiveRoomSummary, LobbyAdminEntry, ViewerProfile } from '../types';

export interface LobbyStateCache {
  scrollY: number;
  activeTab: 'all' | 'live' | 'upcoming' | 'columns' | 'replays' | 'ended';
  keyword: string;
  viewer: ViewerProfile | null;
  adminEntry: LobbyAdminEntry | null;
  liveRooms: LiveRoomSummary[];
  upcomingRooms: LiveRoomSummary[];
  replayRooms: LiveRoomSummary[];
  columns: LiveColumnItem[];
  hasData: boolean;
}

export const lobbyCache: LobbyStateCache = {
  scrollY: 0,
  activeTab: 'all',
  keyword: '',
  viewer: null,
  adminEntry: null,
  liveRooms: [],
  upcomingRooms: [],
  replayRooms: [],
  columns: [],
  hasData: false,
};

export function clearLobbyCache() {
  lobbyCache.scrollY = 0;
  lobbyCache.activeTab = 'all';
  lobbyCache.keyword = '';
  lobbyCache.viewer = null;
  lobbyCache.adminEntry = null;
  lobbyCache.liveRooms = [];
  lobbyCache.upcomingRooms = [];
  lobbyCache.replayRooms = [];
  lobbyCache.columns = [];
  lobbyCache.hasData = false;
}
