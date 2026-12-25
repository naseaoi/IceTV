// 央视各频道的官方副名；只有副名与编号相符才视为同一频道，
// CCTV4 美洲 / 欧洲等节目不同的版本不在表内，保持独立。
const CCTV_CHANNEL_TITLES: Record<string, string[]> = {
  '1': ['综合'],
  '2': ['财经'],
  '3': ['综艺'],
  '4': ['中文国际'],
  '5': ['体育'],
  '5plus': ['体育赛事'],
  '6': ['电影'],
  '7': ['国防军事', '军事'],
  '8': ['电视剧'],
  '9': ['纪录', '纪录片'],
  '10': ['科教'],
  '11': ['戏曲'],
  '12': ['社会与法'],
  '13': ['新闻'],
  '14': ['少儿'],
  '15': ['音乐'],
  '16': ['奥林匹克'],
  '17': ['农业农村'],
};

const CHANNEL_NAME_ALIASES: Record<string, string> = {
  cgtn阿语: 'cgtn阿拉伯语',
  cgtn西语: 'cgtn西班牙语',
};

// 这里的 4K / 8K 是频道名而非画质；CCTV8 4K 压缩后为 cctv84k，不会命中
const CCTV_UHD_CHANNEL =
  /^cctv([48]k)(?:超高清|超清|高清|频道|uhd|fhd|hd|2160p|1080p)*$/;

/**
 * 只去画质与通用词，不识别同台异名。v0.7.10 起的收藏键与上次频道按此结果保存，
 * 改动会让旧数据失配。`+` 有区分意义（CCTV5 与 CCTV5+），不能删掉。
 */
export function stripLiveChannelName(value: string) {
  return value
    .toLowerCase()
    .replace(/[+＋]/g, 'plus')
    .replace(/[\[(（【].*?[\])）】]/g, '')
    .replace(/(4k|8k|1080p|720p|2160p|uhd|fhd|hd|sd)/gi, '')
    .replace(/(高清|超清|标清|频道|综合|蓝光)/g, '')
    .replace(/[^a-z0-9一-龥]/g, '');
}

/** EPG 别名匹配与同频道线路合并共用。 */
export function normalizeLiveChannelName(value: string) {
  const uhdChannel = value
    .toLowerCase()
    .replace(/[\[(（【].*?[\])）】]/g, '')
    .replace(/[^a-z0-9一-龥]/g, '')
    .match(CCTV_UHD_CHANNEL);
  if (uhdChannel) return `cctv${uhdChannel[1]}`;

  const name = stripLiveChannelName(value);
  const cctv = name.match(/^cctv(\d+(?:plus)?)(.+)$/);
  if (cctv && CCTV_CHANNEL_TITLES[cctv[1]]?.includes(cctv[2])) {
    return `cctv${cctv[1]}`;
  }
  return CHANNEL_NAME_ALIASES[name] ?? name;
}
