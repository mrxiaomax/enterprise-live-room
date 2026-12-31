export interface DanmakuConfig {
  enabled: boolean;
  area: 'top' | 'half' | 'full';
  speed: 'slow' | 'normal' | 'fast';
  fontSize: number;
  opacity: number;
}

export interface SiteBrand {
  site_name: string;
  site_subtitle: string;
  logo_url: string | null;
  allow_dev_auth?: boolean;
  builtin_words_enabled?: boolean;
  builtin_words?: string[];
  server_now?: number;
}

export interface ViewerProfile {
  viewer_user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  company_id: string | null;
  company_name: string;
  account_type: 'main' | 'sub' | 'trial' | 'demo' | 'wechat';
  expires_at: string;
  is_muted?: boolean;
  mute_reason?: string;
}

export interface AdminActor {
  role: 'super' | 'operator';
  id: string;
  username: string;
  display_name: string;
  badge_label: '主持人' | '助教';
}

export interface LobbyAdminEntry {
  role: 'super' | 'operator';
  label: string;
  path: string;
}

export interface LiveColumnItem {
  id: string;
  title: string;
  description: string;
  cover_url: string | null;
  sort_order: number;
  status?: 'draft' | 'published' | 'archived';
  room_count?: number;
  created_at?: string;
}

export interface LiveMessageItem {
  id: string;
  room_id: string;
  msg_type: 'viewer' | 'host' | 'assistant' | 'warmup' | 'system';
  sender_user_id: string | null;
  sender_username?: string | null;
  sender_name: string;
  sender_badge: string | null;
  sender_avatar_url?: string | null;
  content: string;
  status?: 'visible' | 'shadow_hidden' | 'deleted';
  moderation_source?: 'keyword' | 'ai' | null;
  moderation_reason?: string | null;
  matched_words?: string[];
  created_at: string;
}

export interface LiveRoomSummary {
  id: string;
  room_code: string;
  column_id: string | null;
  title: string;
  speaker_name: string;
  description: string;
  cover_url: string | null;
  layout_mode: 'landscape' | 'portrait';
  stream_mode: 'recorded' | 'rtmp';
  push_status: 'idle' | 'pushing' | 'interrupted' | 'ended';
  push_delay_seconds?: number;
  flv_play_url?: string;
  hls_play_url?: string;
  status: 'draft' | 'scheduled' | 'live' | 'ended';
  effective_status: 'draft' | 'preview' | 'live' | 'ended' | 'replay';
  visibility_mode?: 'all' | 'companies' | 'public';
  scheduled_start_at: string;
  actual_started_at: string | null;
  ended_at: string | null;
  replay_enabled: boolean;
  video_duration_seconds: number;
  playback_offset_seconds: number;
  countdown_seconds: number;
  server_now: number;
  display_online_count: number | null;
  show_online_count: boolean;
  display_like_count: number | null;
  show_like_count: boolean;
  global_mute: boolean;
  announcement: string;
  pinned_message_id: string | null;
  pinned_message?: LiveMessageItem | null;
  danmaku_config: DanmakuConfig;
  ai_warmup_enabled?: boolean;
  sort_order: number;
  video_url?: string;
  column?: { id: string; title: string } | null;
}

export interface ActiveBroadcasterInfo {
  actor_kind: 'super' | 'operator' | 'guest';
  actor_id: string;
  display_name: string;
  started_at: string;
}

export interface AdminLiveRoom extends LiveRoomSummary {
  stream_app_name: string;
  stream_name: string | null;
  last_push_at: string | null;
  last_push_done_at: string | null;
  custom_flv_url: string | null;
  custom_hls_url: string | null;
  auto_record_replay: boolean;
  active_broadcaster?: ActiveBroadcasterInfo | null;
  visibility_mode: 'all' | 'companies' | 'public';
  allowed_company_ids: string[];
  video_source_type: 'oss' | 'local' | 'url';
  video_url: string;
  video_asset_id: string | null;
  video_oss_key: string | null;
  online_multiplier: number;
  online_base: number;
  like_multiplier: number;
  like_base: number;
  real_online_count: number;
  real_like_count: number;
  peak_real_online: number;
  total_enter_count: number;
  ai_warmup_enabled?: boolean;
  ai_warmup_frequency?: 'low' | 'medium' | 'high';
  ai_warmup_yield_active?: boolean;
  created_at: string;
  updated_at: string;
}

export interface WarmupScriptItem {
  id?: string;
  trigger_second: number;
  nickname: string;
  content: string;
  triggered_at?: string | null;
}

export interface SensitiveWordItem {
  id: string;
  scope: 'global' | 'room';
  room_id: string | null;
  word: string;
  created_by?: string | null;
  created_at: string;
}

export interface LiveBanItem {
  id: string;
  scope: 'room' | 'global';
  room_id: string | null;
  viewer_user_id: string;
  viewer_username: string;
  viewer_display_name: string;
  ban_type: 'mute' | 'kick';
  hide_history: boolean;
  reason: string;
  created_by?: string | null;
  created_at: string;
  lifted_at?: string | null;
}

export interface LiveOperatorItem {
  id: string;
  username: string;
  display_name: string;
  badge_label: '主持人' | '助教';
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface LiveCompanyAccountItem {
  account_id: string;
  username: string;
  display_name: string;
  company_id: string;
  company_name: string;
  account_type: 'main' | 'sub' | 'trial' | 'demo';
  is_super: boolean;
  already_operator: boolean;
}

export interface LiveStreamConfigResponse {
  stream_mode: 'recorded' | 'rtmp';
  push_status: 'idle' | 'pushing' | 'interrupted' | 'ended';
  configured: boolean;
  allow_simulate: boolean;
  auto_record_replay: boolean;
  last_push_at: string | null;
  last_push_done_at: string | null;
  credentials: {
    app_name: string;
    stream_name: string;
    obs_server: string;
    obs_stream_key: string;
    rtmp_push_url: string;
    flv_play_url: string;
    hls_play_url: string;
    expires_at: string;
  } | null;
  webhooks: {
    push_callback_path: string;
    record_callback_path: string;
  };
  events: Array<{
    id: string;
    event_type: 'publish' | 'publish_done' | 'record_ready' | 'manual_interrupt';
    source: 'aliyun_webhook' | 'local_sim' | 'admin';
    payload: Record<string, unknown>;
    created_at: string;
  }>;
}

export interface RoomStatsCompanyItem {
  company_key: string;
  company_id: string | null;
  company_name: string;
  alias_name: string | null;
  is_own_company: boolean;
  is_invited: boolean;
  attended: boolean;
  viewer_count: number;
  total_enter_count: number;
  total_watch_seconds: number;
  avg_watch_seconds: number;
  max_watch_seconds: number;
  message_count: number;
  first_entered_at: string | null;
  last_heartbeat_at: string | null;
}

export interface RoomStatsViewerItem {
  viewer_user_id: string;
  username: string;
  display_name: string;
  company_id: string | null;
  company_name: string;
  account_type: string;
  is_own_company: boolean;
  enter_count: number;
  total_watch_seconds: number;
  message_count: number;
  first_entered_at: string;
  last_heartbeat_at: string;
}

export interface RoomStatsMessageItem {
  id: string;
  sender_user_id: string | null;
  sender_username: string | null;
  sender_name: string;
  company_id: string | null;
  company_name: string;
  account_type: string | null;
  is_own_company: boolean;
  content: string;
  status: 'visible' | 'shadow_hidden';
  moderation_source: 'keyword' | 'ai' | null;
  moderation_reason: string | null;
  created_at: string;
}

export interface RoomStatsResponse {
  summary: {
    room_id: string;
    room_code: string;
    title: string;
    speaker_name: string;
    stream_mode: 'recorded' | 'rtmp';
    visibility_mode: 'all' | 'companies' | 'public';
    status: 'draft' | 'scheduled' | 'live' | 'ended';
    scheduled_start_at: string;
    actual_started_at: string | null;
    ended_at: string | null;
    duration_seconds: number;
    real_online_now: number;
    peak_real_online: number;
    total_enter_count: number;
    unique_viewers: number;
    real_like_count: number;
    visible_message_count: number;
    shadow_hidden_message_count: number;
    viewer_message_count: number;
    commented_viewer_count: number;
    total_watch_seconds: number;
    avg_watch_seconds: number;
    company_count: number;
    invited_company_count: number;
    attended_invited_company_count: number;
    own_company_ids: string[];
  };
  companies: RoomStatsCompanyItem[];
  viewers: RoomStatsViewerItem[];
  messages: RoomStatsMessageItem[];
}
