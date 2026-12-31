import type { LiveRoomSummary } from '../types';

export interface RoomStatusDisplay {
  /** 主状态文案：草稿 / 未开播 / 即将开播 / 直播中 / 信号中断 / 已结束 */
  label: string;
  /** 主状态胶囊样式类 */
  pillClass: 'pill-live' | 'pill-preview' | 'pill-ended';
  /** 是否显示直播脉冲红点 */
  showLiveDot: boolean;
  /** 直播结束后若已开放回放，在主状态旁显示独立的「可回放」标签 */
  showReplayBadge: boolean;
}

type StatusLikeRoom = Pick<
  LiveRoomSummary,
  'effective_status' | 'stream_mode' | 'push_status' | 'countdown_seconds'
>;

/**
 * 全站统一的企业直播间状态展示标准（对标小鹅通 / 视频号 / 腾讯会议直播）：
 * - draft                  -> 草稿
 * - preview (> 30 分钟)     -> 未开播
 * - preview (<= 30 分钟)    -> 即将开播
 * - live (推流正常)          -> 直播中（红点脉冲）
 * - live (实时推流中断)       -> 信号中断（琥珀色）
 * - ended                  -> 已结束
 * - replay                 -> 已结束 + 独立绿色「可回放」小标签
 */
export function resolveRoomStatusDisplay(room: StatusLikeRoom): RoomStatusDisplay {
  if (room.effective_status === 'draft') {
    return {
      label: '草稿',
      pillClass: 'pill-ended',
      showLiveDot: false,
      showReplayBadge: false,
    };
  }

  if (room.effective_status === 'live') {
    if (room.stream_mode === 'rtmp' && room.push_status === 'interrupted') {
      return {
        label: '信号中断',
        pillClass: 'pill-preview',
        showLiveDot: false,
        showReplayBadge: false,
      };
    }
    return {
      label: '直播中',
      pillClass: 'pill-live',
      showLiveDot: true,
      showReplayBadge: false,
    };
  }

  if (room.effective_status === 'preview') {
    const isSoon = typeof room.countdown_seconds === 'number' && room.countdown_seconds > 0 && room.countdown_seconds <= 1800;
    return {
      label: isSoon ? '即将开播' : '未开播',
      pillClass: 'pill-preview',
      showLiveDot: false,
      showReplayBadge: false,
    };
  }

  if (room.effective_status === 'replay') {
    return {
      label: '已结束',
      pillClass: 'pill-ended',
      showLiveDot: false,
      showReplayBadge: true,
    };
  }

  return {
    label: '已结束',
    pillClass: 'pill-ended',
    showLiveDot: false,
    showReplayBadge: false,
  };
}
