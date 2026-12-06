import { createContext } from 'react';

// 接在骨架后挂载的封面立即显示扫光，跳过客户端默认的延迟，骨架与封面占位之间不出现静止灰块
export const CoverLoadingImmediateContext = createContext(false);
