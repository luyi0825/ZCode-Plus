// 应用 logo 资产按产品身份选择：Plus / Plus Dev 显示 Z+（右上角青色加号），其余身份用原版 Z。
// 编译期注入见 vite.config.ts 的 __ZCODE_PRODUCT_FLAVOR__；与桌面包图标资产（build/plus）同一套身份语义。
import { ZCODE_PRODUCT_FLAVOR } from "@zcode/shared";
import appLogoDefaultUrl from "@/assets/provider-icons/logo-zai.svg";
import appLogoPlusUrl from "@/assets/provider-icons/logo-zai-plus.svg";

/** Plus 系身份的 logo 统一叠加加号角标（标题栏、启动页、引导页、登录页共用）。 */
export const showsPlusLogoAccent =
  ZCODE_PRODUCT_FLAVOR === "plus" || ZCODE_PRODUCT_FLAVOR === "plus-dev";

export const appLogoUrl = showsPlusLogoAccent ? appLogoPlusUrl : appLogoDefaultUrl;
