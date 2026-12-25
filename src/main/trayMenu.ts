import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, screen, type NativeImage } from 'electron';

export interface TraySlotItem {
  id: string;
  name: string;
  running: boolean;
  eco: boolean;
  cpuPercent: number;
  memoryMB: number;
}

export interface TrayMenuState {
  logoPath: string;
  muteAll: boolean;
  allEco: boolean;
  totalCpu: number;
  totalMemoryMB: number;
  slots: TraySlotItem[];
}

// [Tray Popup Menu]
let trayWin: BrowserWindow | null = null;
let trayReady = false;
let pendingState: TrayMenuState | null = null;
let lastStructureKey = '';
let lastMetricsKey = '';
let lastRenderedSlotCount = -1;
let lastClosedAt = 0;
let cachedLogoDataUrl = '';

const PLAY_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#34d399"><path fill="currentColor" fill-rule="evenodd" d="M22 12C22 10.9648 21.4695 9.92953 20.4086 9.35258L7.59661 2.38548C5.53435 1.26402 3 2.72368 3 5.0329L3 12H22Z" clip-rule="evenodd"/><path fill="currentColor" d="M7.59662 21.6145L20.4086 14.6474C21.4695 14.0705 22 13.0352 22 12H3L3 18.9671C3 21.2763 5.53435 22.736 7.59662 21.6145Z" opacity=".5"/></svg>';
const POWER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#fb7185"><path fill="currentColor" d="M8.7919 4.39712C9.17345 4.23591 9.35208 3.79591 9.19087 3.41435C9.02966 3.0328 8.58966 2.85417 8.2081 3.01538C4.70832 4.49406 2.25 7.95925 2.25 12.0003C2.25 17.3851 6.61522 21.7503 12 21.7503C17.3848 21.7503 21.75 17.3851 21.75 12.0003C21.75 7.95925 19.2917 4.49406 15.7919 3.01538C15.4103 2.85417 14.9703 3.0328 14.8091 3.41435C14.6479 3.79591 14.8265 4.23591 15.2081 4.39712C18.1722 5.64947 20.25 8.58312 20.25 12.0003C20.25 16.5567 16.5563 20.2503 12 20.2503C7.44365 20.2503 3.75 16.5567 3.75 12.0003C3.75 8.58312 5.82779 5.64947 8.7919 4.39712Z" opacity=".5"/><path fill="currentColor" d="M12.75 2C12.75 1.58579 12.4142 1.25 12 1.25C11.5858 1.25 11.25 1.58579 11.25 2V6C11.25 6.41421 11.5858 6.75 12 6.75C12.4142 6.75 12.75 6.41421 12.75 6V2Z"/></svg>';
const RESTART_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#38bdf8"><path fill="currentColor" fill-rule="evenodd" d="M6.87348 7.87351C9.01606 5.73093 12.1674 5.20915 14.8007 6.31053L15.9309 5.18031C12.6515 3.53123 8.55119 4.07447 5.81282 6.81285C2.39573 10.2299 2.39573 15.7701 5.81282 19.1872C9.2299 22.6043 14.7701 22.6043 18.1872 19.1872C20.1746 17.1998 21.0057 14.4934 20.6819 11.9074C20.6304 11.4964 20.2555 11.2049 19.8445 11.2564C19.4335 11.3078 19.142 11.6827 19.1935 12.0937C19.4622 14.2401 18.7727 16.4803 17.1265 18.1266C14.2952 20.9579 9.70478 20.9579 6.87348 18.1266C4.04217 15.2953 4.04217 10.7048 6.87348 7.87351Z" clip-rule="evenodd" opacity=".5"/><path fill="currentColor" d="M18.7212 4.20119C18.7212 3.89785 18.5384 3.62437 18.2582 3.50828C17.9779 3.3922 17.6553 3.45637 17.4408 3.67086L15.9314 5.18028L14.8012 6.3105L13.1982 7.9135C12.9837 8.128 12.9195 8.45059 13.0356 8.73085C13.1517 9.0111 13.4252 9.19383 13.7285 9.19383H17.9712C18.3854 9.19383 18.7212 8.85805 18.7212 8.44383V4.20119Z"/></svg>';
const VOL_ON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#22d3ee"><path fill="currentColor" d="M2.00299 11.7155C2.04033 9.87326 2.059 8.95215 2.67093 8.16363C2.78262 8.0197 2.9465 7.8487 3.08385 7.73274C3.83639 7.09741 4.82995 7.09741 6.81706 7.09741C7.527 7.09741 7.88197 7.09741 8.22035 7.00452C8.29067 6.98522 8.36024 6.96296 8.4289 6.93781C8.75936 6.81674 9.05574 6.60837 9.64851 6.19161C11.9872 4.54738 13.1565 3.72527 14.138 4.08241C14.3261 4.15088 14.5083 4.24972 14.671 4.37162C15.5194 5.00744 15.5839 6.48675 15.7128 9.44537C15.7606 10.5409 15.7931 11.4785 15.7931 12C15.7931 12.5215 15.7606 13.4591 15.7128 14.5546C15.5839 17.5132 15.5194 18.9926 14.671 19.6284C14.5083 19.7503 14.3261 19.8491 14.138 19.9176C13.1565 20.2747 11.9872 19.4526 9.64851 17.8084C9.05574 17.3916 8.75936 17.1833 8.4289 17.0622C8.36024 17.037 8.29067 17.0148 8.22035 16.9955C7.88197 16.9026 7.52701 16.9026 6.81706 16.9026C4.82995 16.9026 3.83639 16.9026 3.08385 16.2673C2.9465 16.1513 2.78262 15.9803 2.67093 15.8364C2.059 15.0478 2.04033 14.1267 2.00299 12.2845C2.00103 12.1878 2 12.0928 2 12C2 11.9072 2.00103 11.8122 2.00299 11.7155Z"/><g fill="currentColor" opacity=".5"><path d="M19.2746 5.42387C19.5927 5.15879 20.0661 5.20161 20.3313 5.51957L19.8371 5.93168C20.3266 5.52381 20.3322 5.52058 20.3322 5.52055L20.3371 5.52641C20.3392 5.52898 20.3412 5.53274 20.344 5.53618C20.3496 5.54323 20.3572 5.55188 20.3654 5.56254C20.3821 5.58407 20.4039 5.61303 20.4299 5.64946C20.4821 5.72258 20.5521 5.82617 20.633 5.96098C20.7949 6.23078 21.0016 6.62665 21.2053 7.15629C21.6134 8.21765 22.0051 9.80885 22.0051 12C22.0051 14.1912 21.6134 15.7824 21.2053 16.8438C21.0016 17.3735 20.7949 17.7693 20.633 18.0391C20.5521 18.1739 20.4821 18.2775 20.4299 18.3506C20.4039 18.3871 20.3821 18.416 20.3654 18.4375C20.3572 18.4482 20.3496 18.4569 20.344 18.4639C20.3412 18.4673 20.3392 18.4711 20.3371 18.4737L20.3322 18.4786C20.331 18.4777 20.3049 18.4582 19.7551 18L20.3313 18.4805C20.0661 18.7985 19.5928 18.8413 19.2746 18.5762C18.9764 18.3275 18.9203 17.8962 19.133 17.5811L19.175 17.5254L19.176 17.5235L19.1779 17.5215L19.1789 17.5196C19.1843 17.5126 19.1946 17.4989 19.2092 17.4786C19.2389 17.4369 19.2863 17.3669 19.3459 17.2676C19.4653 17.0687 19.6337 16.7509 19.8049 16.3057C20.1467 15.4171 20.5051 14.0084 20.5051 12C20.5051 9.99167 20.1467 8.583 19.8049 7.69438C19.6337 7.2492 19.4653 6.93139 19.3459 6.73247C19.2863 6.63321 19.2389 6.56316 19.2092 6.52153L19.1789 6.48051L19.133 6.41899C18.9203 6.10392 18.9764 5.67254 19.2746 5.42387Z"/><path d="M17.757 8.41606C18.0899 8.21886 18.5105 8.34635 18.6955 8.70122V8.70317L18.6965 8.70415L18.6984 8.70708L18.7014 8.71391L18.7102 8.73247C18.7168 8.74618 18.7252 8.7633 18.7346 8.78422C18.7534 8.82641 18.7778 8.88399 18.8049 8.9561C18.859 9.10037 18.9256 9.30565 18.9904 9.57524C19.1203 10.1154 19.2414 10.912 19.2414 12C19.2414 13.0884 19.1203 13.8856 18.9904 14.4258C18.9256 14.6956 18.859 14.9007 18.8049 15.045C18.7779 15.117 18.7534 15.1737 18.7346 15.2159C18.7252 15.237 18.7168 15.2548 18.7102 15.2686L18.7014 15.2862L18.6984 15.293L18.6965 15.2959L18.6955 15.2979C18.6927 15.2964 18.6524 15.2734 18.092 14.9415L18.6955 15.2979C18.5105 15.6529 18.09 15.7822 17.757 15.585C17.4271 15.3894 17.3064 14.9473 17.4846 14.5938L17.4895 14.584C17.4957 14.57 17.5077 14.5417 17.5236 14.4991C17.5557 14.4136 17.6045 14.2687 17.6545 14.0606C17.7545 13.6448 17.8625 12.9705 17.8625 12C17.8625 11.03 17.7544 10.3563 17.6545 9.94047C17.6045 9.73233 17.5557 9.58751 17.5236 9.502C17.5076 9.45935 17.4958 9.43118 17.4895 9.41704L17.4846 9.40727C17.3064 9.05383 17.4271 8.61172 17.757 8.41606Z"/></g></svg>';
const VOL_OFF_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:rgba(255,255,255,0.4)"><path fill="currentColor" d="M21.4697 1.46967C21.7626 1.17678 22.2373 1.17678 22.5302 1.46967C22.8231 1.76257 22.8231 2.23734 22.5302 2.53022L2.53022 22.5302C2.23734 22.8231 1.76257 22.8231 1.46967 22.5302C1.17678 22.2373 1.17678 21.7626 1.46967 21.4697L5.9394 16.999C4.6058 16.9989 3.93022 16.9957 3.33979 16.7226C2.79221 16.4693 2.24414 15.9539 1.95795 15.4228C1.64479 14.8415 1.60876 14.2369 1.5351 13.0283C1.51331 12.6707 1.49995 12.3223 1.49994 11.9999C1.49994 11.6776 1.51331 11.3291 1.5351 10.9716C1.60876 9.76315 1.64498 9.15828 1.95795 8.57709C2.24412 8.04597 2.79224 7.53065 3.33979 7.27729C3.93911 7 4.62605 6.99994 5.99994 6.99994C6.51201 6.99994 6.76853 6.99983 7.01654 6.95795C7.2615 6.91655 7.5002 6.84437 7.72748 6.74408C7.95759 6.64253 8.17205 6.50154 8.59955 6.21967L8.8183 6.07514C11.3611 4.39858 12.6328 3.56053 13.7001 3.92475C13.9046 3.99455 14.1024 4.09546 14.2792 4.21967C14.9995 4.72583 15.1992 5.75627 15.3193 7.61908L21.4697 1.46967Z"/><g fill="currentColor" opacity=".5"><path d="M15.4131 9.39455C15.465 10.5117 15.501 11.4682 15.501 12C15.501 12.532 15.465 13.4885 15.4131 14.6055C15.2729 17.6225 15.2028 19.1309 14.2803 19.7793C14.1034 19.9036 13.9048 20.0044 13.7002 20.0742C12.633 20.4382 11.3618 19.6002 8.81934 17.9239L8.59961 17.7793C8.17228 17.4976 7.95858 17.3564 7.72852 17.2549C7.50106 17.1545 7.26175 17.0824 7.0166 17.041C7.00009 17.0383 6.98346 17.0357 6.9668 17.0332L15.377 8.62405C15.389 8.86914 15.4006 9.12602 15.4131 9.39455Z"/><path d="M20.2178 6.23733C20.5932 6.06233 21.0398 6.22518 21.2148 6.60061C21.6914 7.62333 22.2499 9.38339 22.25 12C22.2499 14.1913 21.8584 15.7835 21.4502 16.8447C21.2466 17.374 21.0397 17.7693 20.8779 18.0391C20.7972 18.1737 20.727 18.2775 20.6748 18.3506C20.6489 18.3868 20.6269 18.416 20.6104 18.4375C20.6021 18.4482 20.5945 18.4578 20.5889 18.4649C20.5863 18.468 20.584 18.4712 20.582 18.4737C20.5809 18.4749 20.579 18.4765 20.5781 18.4776L20.5771 18.4795C20.5765 18.4796 20.5617 18.4681 20 18L20.5762 18.4805C20.311 18.7984 19.8376 18.8411 19.5195 18.5762C19.2221 18.3279 19.1656 17.8978 19.377 17.583L19.4229 17.5225L19.4238 17.5205L19.4541 17.4785C19.4839 17.4369 19.5314 17.3667 19.5908 17.2676C19.7101 17.0688 19.8787 16.7514 20.0498 16.3067C20.3916 15.4181 20.7499 14.0082 20.75 12C20.7499 9.60401 20.2395 8.05953 19.8545 7.23342C19.6799 6.85816 19.8426 6.41231 20.2178 6.23733Z"/><path d="M17.8857 8.61135C18.2768 8.47515 18.7045 8.68128 18.8408 9.07229C19.0178 9.58014 19.25 10.5295 19.25 12.001C19.2499 13.1106 19.1178 13.9238 18.9766 14.4746C18.9061 14.7494 18.8332 14.9585 18.7744 15.1055C18.7451 15.1788 18.7187 15.2373 18.6982 15.2803C18.6881 15.3015 18.6791 15.3201 18.6719 15.334L18.6592 15.3594C18.6586 15.3603 18.6577 15.3615 18.6572 15.3623L18.6562 15.3633L18 15.001L18.6553 15.3643C18.4541 15.726 17.9977 15.8572 17.6357 15.6563C17.2738 15.4552 17.144 14.9987 17.3447 14.6367C17.3515 14.6224 17.3645 14.5921 17.3818 14.5489C17.4167 14.4617 17.469 14.3136 17.5234 14.1016C17.6321 13.6776 17.7499 12.9903 17.75 12.001C17.75 10.6905 17.5432 9.90899 17.4238 9.56643C17.2875 9.17534 17.4947 8.74773 17.8857 8.61135Z"/><path d="M17.3389 14.6465C17.3389 14.6465 17.3392 14.645 17.3398 14.6436C17.3402 14.6428 17.3412 14.6417 17.3418 14.6406L17.3389 14.6465Z"/></g></svg>';
const CPU_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#34d399"><path fill="currentColor" d="M9.18091 9.18091C9.23402 9.1278 9.32886 9.06211 9.63147 9.02143C9.95415 8.97804 10.3921 8.97656 11.0696 8.97656H12.9301C13.6075 8.97656 14.0455 8.97804 14.3682 9.02143C14.6708 9.06211 14.7656 9.1278 14.8187 9.18091C14.8718 9.23402 14.9375 9.32886 14.9782 9.63147C15.0216 9.95415 15.0231 10.3921 15.0231 11.0696V12.9301C15.0231 13.6075 15.0216 14.0455 14.9782 14.3682C14.9375 14.6708 14.8718 14.7656 14.8187 14.8187C14.7656 14.8718 14.6708 14.9375 14.3682 14.9782C14.0455 15.0216 13.6075 15.0231 12.9301 15.0231H11.0696C10.3921 15.0231 9.95415 15.0216 9.63147 14.9782C9.32886 14.9375 9.23402 14.8718 9.18091 14.8187C9.1278 14.7656 9.06211 14.6708 9.02143 14.3682C8.97804 14.0455 8.97656 13.6075 8.97656 12.9301V11.0696C8.97656 10.3921 8.97804 9.95415 9.02143 9.63147C9.06211 9.32886 9.1278 9.23402 9.18091 9.18091Z" opacity=".5"/><path fill="currentColor" d="M11.8311 9.7334C12.055 9.42015 12.4903 9.34769 12.8037 9.57129C13.1172 9.79524 13.1907 10.2314 12.9668 10.5449L12.4258 11.3018H12.9307C13.1918 11.3019 13.4313 11.4484 13.5508 11.6807C13.6702 11.913 13.6499 12.1927 13.498 12.4053L12.1689 14.2656C11.945 14.5791 11.5088 14.6517 11.1953 14.4277C10.8821 14.2037 10.8093 13.7675 11.0332 13.4541L11.5742 12.6973H11.0693C10.8082 12.6971 10.5687 12.5506 10.4492 12.3184C10.3299 12.0861 10.3502 11.8063 10.502 11.5938L11.8311 9.7334Z"/><path fill="currentColor" fill-rule="evenodd" d="M14.791 2C15.176 2.00017 15.4881 2.31224 15.4883 2.69727V5.48828C15.4883 5.52476 15.4859 5.56073 15.4805 5.5957C16.4163 5.71069 17.0645 5.94925 17.5576 6.44238C18.0508 6.93552 18.2893 7.58367 18.4043 8.51953C18.4393 8.51413 18.4752 8.51172 18.5117 8.51172H21.3027C21.6878 8.51194 21.9998 8.82395 22 9.20898C22 9.59416 21.6879 9.90701 21.3027 9.90723H18.4951C18.5066 10.3286 18.5107 10.7922 18.5117 11.3027H21.3027C21.6879 11.303 22 11.6148 22 12C22 12.3852 21.6879 12.697 21.3027 12.6973H18.5107C18.5097 13.2078 18.5066 13.6714 18.4951 14.0928H21.3027C21.6879 14.093 22 14.4058 22 14.791C21.9998 15.176 21.6878 15.4881 21.3027 15.4883H18.5117C18.4752 15.4883 18.4393 15.4859 18.4043 15.4805C18.2893 16.4163 18.0508 17.0645 17.5576 17.5576C17.0645 18.0508 16.4163 18.2893 15.4805 18.4043C15.4859 18.4393 15.4883 18.4752 15.4883 18.5117V21.3027C15.4881 21.6878 15.176 21.9998 14.791 22C14.4058 22 14.093 21.6879 14.0928 21.3027V18.4951C13.6714 18.5066 13.2078 18.5107 12.6973 18.5117V21.3027C12.697 21.6879 12.3852 22 12 22C11.6148 22 11.303 21.6879 11.3027 21.3027V18.5107C10.7922 18.5097 10.3286 18.5066 9.90723 18.4951V21.3027C9.90701 21.6879 9.59416 22 9.20898 22C8.82395 21.9998 8.51194 21.6878 8.51172 21.3027V18.5117C8.51172 18.4752 8.51413 18.4393 8.51953 18.4043C7.58367 18.2893 6.93552 18.0508 6.44238 17.5576C5.94925 17.0645 5.71069 16.4163 5.5957 15.4805C5.56073 15.4859 5.52476 15.4883 5.48828 15.4883H2.69727C2.31224 15.4881 2.00017 15.176 2 14.791C2 14.4058 2.31214 14.093 2.69727 14.0928H5.50488C5.49336 13.6714 5.48935 13.2078 5.48828 12.6973H2.69727C2.31214 12.697 2 12.3852 2 12C2 11.6148 2.31214 11.303 2.69727 11.3027H5.48926C5.49032 10.7922 5.49336 10.3286 5.50488 9.90723H2.69727C2.31214 9.90701 2 9.59416 2 9.20898C2.00017 8.82395 2.31224 8.51194 2.69727 8.51172H5.48828C5.52476 8.51172 5.56073 8.51413 5.5957 8.51953C5.71069 7.58367 5.94925 6.93552 6.44238 6.44238C6.93552 5.94925 7.58367 5.71069 8.51953 5.5957C8.51413 5.56073 8.51172 5.52476 8.51172 5.48828V2.69727C8.51194 2.31224 8.82395 2.00017 9.20898 2C9.59416 2 9.90701 2.31214 9.90723 2.69727V5.50488C10.3286 5.49336 10.7922 5.48935 11.3027 5.48828V2.69727C11.303 2.31214 11.6148 2 12 2C12.3852 2 12.697 2.31214 12.6973 2.69727V5.48926C13.2078 5.49032 13.6714 5.49336 14.0928 5.50488V2.69727C14.093 2.31214 14.4058 2 14.791 2ZM11.0234 7.58105C10.4051 7.58102 9.87196 7.58131 9.44531 7.63867C8.98812 7.70019 8.54981 7.83886 8.19434 8.19434C7.83886 8.54981 7.70019 8.98812 7.63867 9.44531C7.58131 9.87196 7.58102 10.4051 7.58105 11.0234V12.9766C7.58102 13.5949 7.58131 14.128 7.63867 14.5547C7.70019 15.0119 7.83886 15.4502 8.19434 15.8057C8.54981 16.1611 8.98812 16.2998 9.44531 16.3613C9.87195 16.4187 10.4051 16.419 11.0234 16.4189H12.9766C13.5949 16.419 14.128 16.4187 14.5547 16.3613C15.0119 16.2998 15.4502 16.1611 15.8057 15.8057C16.1611 15.4502 16.2998 15.0119 16.3613 14.5547C16.4187 14.128 16.419 13.5949 16.4189 12.9766V11.0234C16.419 10.4051 16.4187 9.87196 16.3613 9.44531C16.2998 8.98812 16.1611 8.54981 15.8057 8.19434C15.4502 7.83886 15.0119 7.70019 14.5547 7.63867C14.128 7.58131 13.5949 7.58102 12.9766 7.58105H11.0234Z" clip-rule="evenodd"/></svg>';
const RAM_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#38bdf8"><g fill="currentColor" opacity=".5"><path d="M14 21H10C6.22876 21 4.34315 21 3.17157 19.8284C2 18.6569 2 16.7712 2 13V12.75H22V13C22 16.7712 22 18.6569 20.8284 19.8284C19.6569 21 17.7712 21 14 21Z"/><path d="M10 3H14C17.7712 3 19.6569 3 20.8284 4.17157C22 5.34315 22 7.22876 22 11V11.25H2V11C2 7.22876 2 5.34315 3.17157 4.17157C4.34315 3 6.22876 3 10 3Z"/></g><path fill="currentColor" d="M6 14.75C6.41421 14.75 6.75 15.0858 6.75 15.5V17.5C6.75 17.9142 6.41421 18.25 6 18.25C5.58579 18.25 5.25 17.9142 5.25 17.5V15.5C5.25 15.0858 5.58579 14.75 6 14.75Z"/><path fill="currentColor" d="M9 14.75C9.41421 14.75 9.75 15.0858 9.75 15.5V17.5C9.75 17.9142 9.41421 18.25 9 18.25C8.58579 18.25 8.25 17.9142 8.25 17.5V15.5C8.25 15.0858 8.58579 14.75 9 14.75Z"/><path fill="currentColor" d="M18 15.75C18.4142 15.75 18.75 16.0858 18.75 16.5C18.75 16.9142 18.4142 17.25 18 17.25H13.5C13.0858 17.25 12.75 16.9142 12.75 16.5C12.75 16.0858 13.0858 15.75 13.5 15.75H18Z"/><path fill="currentColor" d="M22 12.75H2V11.25H22V12.75Z"/><path fill="currentColor" d="M6 5.75C6.41421 5.75 6.75 6.08579 6.75 6.5V8.5C6.75 8.91421 6.41421 9.25 6 9.25C5.58579 9.25 5.25 8.91421 5.25 8.5V6.5C5.25 6.08579 5.58579 5.75 6 5.75Z"/><path fill="currentColor" d="M9 5.75C9.41421 5.75 9.75 6.08579 9.75 6.5V8.5C9.75 8.91421 9.41421 9.25 9 9.25C8.58579 9.25 8.25 8.91421 8.25 8.5V6.5C8.25 6.08579 8.58579 5.75 9 5.75Z"/><path fill="currentColor" d="M18 6.75C18.4142 6.75 18.75 7.08579 18.75 7.5C18.75 7.91421 18.4142 8.25 18 8.25H13.5C13.0858 8.25 12.75 7.91421 12.75 7.5C12.75 7.08579 13.0858 6.75 13.5 6.75H18Z"/></svg>';

export function isTrayMenuOpen(): boolean {
  return Boolean(trayWin && !trayWin.isDestroyed());
}

export function isTrayWebContents(wc: Electron.WebContents): boolean {
  return Boolean(trayWin && !trayWin.isDestroyed() && trayWin.webContents === wc);
}

export function closeTrayMenu(): void {
  if (trayWin && !trayWin.isDestroyed()) {
    lastClosedAt = Date.now();
    trayWin.destroy();
  }
  trayWin = null;
  trayReady = false;
  pendingState = null;
  lastStructureKey = '';
  lastMetricsKey = '';
  lastRenderedSlotCount = -1;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readLogoDataUrl(logoPath: string): string {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  try {
    cachedLogoDataUrl = `data:image/png;base64,${fs.readFileSync(logoPath).toString('base64')}`;
    return cachedLogoDataUrl;
  } catch {
    return '';
  }
}

function buildStructureKey(state: TrayMenuState): string {
  const visible = state.slots
    .slice(0, 8)
    .map((s) => `${s.id}:${s.name}:${s.running ? 1 : 0}:${s.eco ? 1 : 0}`)
    .join('|');
  return `${state.muteAll ? 1 : 0}:${state.allEco ? 1 : 0}:${state.slots.length}:${visible}`;
}

function buildMetricsKey(state: TrayMenuState): string {
  const visible = state.slots
    .slice(0, 8)
    .map((s) => `${s.id}:${s.cpuPercent.toFixed(1)}:${s.memoryMB}`)
    .join('|');
  return `${state.totalCpu.toFixed(1)}:${state.totalMemoryMB}:${visible}`;
}

function computeMenuHeight(visibleCount: number): number {
  const slotsHeight = visibleCount > 0 ? visibleCount * 34 + 16 : 0;
  return Math.min(460, 126 + slotsHeight);
}

function renderInnerHtml(state: TrayMenuState, logoDataUrl: string): string {
  const visibleSlots = state.slots.slice(0, 8);
  const runningCount = state.slots.filter((s) => s.running).length;
  const anyRunning = runningCount > 0;

  const slotsHtml = visibleSlots
    .map(
      (s) => `
      <div class="slot-row">
        <button class="slot-main" data-action="focus-slot" data-slot-id="${escapeHtml(s.id)}">
          <span class="dot ${s.running ? 'dot-on' : 'dot-off'}"></span>
          <span class="slot-name">${escapeHtml(s.name)}</span>
          ${
            s.running
              ? `<span class="slot-stats"><span class="slot-stat">${CPU_SVG}<span data-slot-cpu="${escapeHtml(s.id)}">${s.cpuPercent.toFixed(1)}%</span></span><span class="slot-stat">${RAM_SVG}<span data-slot-ram="${escapeHtml(s.id)}">${s.memoryMB} MB</span></span></span>`
              : '<span class="slot-stopped">Parada</span>'
          }
        </button>
        <div class="slot-right">
          <button
            class="mini-btn"
            data-action="reload-slot"
            data-slot-id="${escapeHtml(s.id)}"
            ${s.running ? '' : 'disabled'}
          >
            ${RESTART_SVG}
          </button>
          <button
            class="mini-btn"
            data-action="toggle-slot"
            data-slot-id="${escapeHtml(s.id)}"
          >
            ${s.running ? POWER_SVG : PLAY_SVG}
          </button>
        </div>
      </div>`,
    )
    .join('');

  return `
    <div class="header">
      ${logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="Midgard" />` : '<span class="brand">MIDGARD</span>'}
      <div class="metrics">
        <span class="metric-item">
          ${CPU_SVG}
          <span data-metric="total-cpu">${state.totalCpu.toFixed(1)}%</span>
        </span>
        <span class="sep">|</span>
        <span class="metric-item">
          ${RAM_SVG}
          <span data-metric="total-ram">${state.totalMemoryMB} MB</span>
        </span>
      </div>
    </div>

    <div class="actions">
      <button class="icon-btn" data-action="toggle-mute-all">
        ${state.muteAll ? VOL_OFF_SVG : VOL_ON_SVG}
      </button>

      <button class="icon-btn" data-action="toggle-eco-all">
        <svg viewBox="0 0 24 24" fill="none" style="color:${state.allEco ? '#34d399' : 'rgba(255,255,255,0.45)'}"><path fill="currentColor" d="M12 2C12.4992 2 12.9986 2.10821 13.4629 2.3252C14.5712 2.84325 15.5689 3.62056 16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V2Z" opacity=".5"/><path fill="currentColor" d="M16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V9L16.4316 4.56836Z" opacity=".5"/><path fill="currentColor" d="M18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V14.5L18.6143 7.88574Z" opacity=".5"/><path fill="currentColor" d="M19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V19.5L19.8105 11.6895Z" opacity=".5"/><path fill="currentColor" d="M12 22C7.58172 22 4 18.3539 4 13.8564C4.0001 9.39433 6.55344 4.18719 10.5371 2.3252C11.0014 2.10821 11.5008 2 12 2V22Z"/></svg>
      </button>

      <button class="icon-btn" data-action="reload-all" ${anyRunning ? '' : 'disabled'}>
        ${RESTART_SVG}
      </button>

      <button class="icon-btn" data-action="toggle-all-running">
        ${anyRunning ? POWER_SVG : PLAY_SVG}
      </button>
    </div>

    ${visibleSlots.length > 0 ? `<div class="slots">${slotsHtml}</div>` : ''}

    <button class="quit-btn" data-action="open-confirm">
      <svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M9.052 4.5C9 5.07763 9 5.80355 9 6.72183V17.2781C9 18.1964 9 18.9224 9.05201 19.5H8C5.64298 19.5 4.46447 19.5 3.73223 18.7678C3 18.0355 3 16.857 3 14.5V9.5C3 7.14298 3 5.96447 3.73223 5.23223C4.46447 4.5 5.64298 4.5 8 4.5H9.052Z" opacity=".5"/><path fill="currentColor" fill-rule="evenodd" d="M9.70725 2.4087C9 3.03569 9 4.18259 9 6.4764V17.5236C9 19.8174 9 20.9643 9.70725 21.5913C10.4145 22.2183 11.4955 22.0297 13.6576 21.6526L15.9864 21.2465C18.3809 20.8288 19.5781 20.62 20.2891 19.7417C21 18.8635 21 17.5933 21 15.0529V8.94711C21 6.40671 21 5.13652 20.2891 4.25826C19.5781 3.37999 18.3809 3.17118 15.9864 2.75354L13.6576 2.34736C11.4955 1.97026 10.4145 1.78171 9.70725 2.4087ZM12.75 10.9535C12.75 10.52 12.4142 10.1686 12 10.1686C11.5858 10.1686 11.25 10.52 11.25 10.9535V13.0465C11.25 13.48 11.5858 13.8314 12 13.8314C12.4142 13.8314 12.75 13.48 12.75 13.0465V10.9535Z" clip-rule="evenodd"/></svg>
    </button>
  `;
}

export function updateTrayMenu(state: TrayMenuState): void {
  if (!trayWin || trayWin.isDestroyed() || trayWin.webContents.isDestroyed()) return;
  if (!trayReady) {
    pendingState = state;
    return;
  }

  const nextStructureKey = buildStructureKey(state);
  const nextMetricsKey = buildMetricsKey(state);
  if (nextStructureKey === lastStructureKey && nextMetricsKey === lastMetricsKey) return;

  if (nextStructureKey === lastStructureKey) {
    lastMetricsKey = nextMetricsKey;
    const patch = {
      totalCpu: `${state.totalCpu.toFixed(1)}%`,
      totalRam: `${state.totalMemoryMB} MB`,
      slots: state.slots.slice(0, 8).map((s) => ({
        id: s.id,
        cpu: `${s.cpuPercent.toFixed(1)}%`,
        ram: `${s.memoryMB} MB`,
      })),
    };
    void trayWin.webContents
      .executeJavaScript(
        `(() => { const d = ${JSON.stringify(patch)}; const tc = document.querySelector('[data-metric="total-cpu"]'); if (tc) tc.textContent = d.totalCpu; const tr = document.querySelector('[data-metric="total-ram"]'); if (tr) tr.textContent = d.totalRam; for (const s of d.slots) { const sc = document.querySelector('[data-slot-cpu="' + CSS.escape(s.id) + '"]'); if (sc) sc.textContent = s.cpu; const sr = document.querySelector('[data-slot-ram="' + CSS.escape(s.id) + '"]'); if (sr) sr.textContent = s.ram; } })()`,
        true,
      )
      .catch(() => {});
    return;
  }

  lastStructureKey = nextStructureKey;
  lastMetricsKey = nextMetricsKey;

  const visibleCount = Math.min(state.slots.length, 8);
  if (visibleCount !== lastRenderedSlotCount) {
    lastRenderedSlotCount = visibleCount;
    const bounds = trayWin.getBounds();
    const nextHeight = computeMenuHeight(visibleCount);
    if (bounds.height !== nextHeight) {
      const wa = screen.getDisplayMatching(bounds).workArea;
      const clampedY = Math.max(
        wa.y + 8,
        Math.min(wa.y + wa.height - nextHeight - 8, bounds.y + (bounds.height - nextHeight)),
      );
      trayWin.setBounds({
        x: bounds.x,
        y: clampedY,
        width: bounds.width,
        height: nextHeight,
      });
    }
  }

  const logoDataUrl = readLogoDataUrl(state.logoPath);
  const inner = renderInnerHtml(state, logoDataUrl);
  void trayWin.webContents
    .executeJavaScript(
      `(() => { const p = document.getElementById('panel'); if (!p) return; const prev = p.querySelector('.slots'); const scrollTop = prev ? prev.scrollTop : 0; p.innerHTML = ${JSON.stringify(inner)}; if (scrollTop) { const next = p.querySelector('.slots'); if (next) next.scrollTop = scrollTop; } })()`,
      true,
    )
    .catch(() => {});
}

export function openTrayMenu(icon: NativeImage, state: TrayMenuState): void {
  if (trayWin && !trayWin.isDestroyed()) {
    closeTrayMenu();
    return;
  }
  if (Date.now() - lastClosedAt < 180) return;

  const logoDataUrl = readLogoDataUrl(state.logoPath);
  const visibleCount = Math.min(state.slots.length, 8);
  const width = 316;
  const height = computeMenuHeight(visibleCount);

  lastStructureKey = buildStructureKey(state);
  lastMetricsKey = buildMetricsKey(state);
  lastRenderedSlotCount = visibleCount;
  trayReady = false;
  pendingState = null;

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;
  const x = Math.max(wa.x + 8, Math.min(wa.x + wa.width - width - 8, Math.round(cursor.x - width / 2)));
  const y = Math.max(wa.y + 8, Math.min(wa.y + wa.height - height - 8, Math.round(cursor.y - height - 10)));

  const popup = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    roundedCorners: false,
    hasShadow: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    icon,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/trayPreload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  trayWin = popup;

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: transparent;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #fff;
      user-select: none;
      overflow: hidden;
    }
    .panel {
      width: 100%;
      height: 100%;
      background: #141414;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 6px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .logo {
      height: 14px;
      width: auto;
      object-fit: contain;
    }
    .brand {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
    }
    .metrics {
      height: 24px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      padding: 0 8px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: rgba(255, 255, 255, 0.85);
      font-variant-numeric: tabular-nums;
    }
    .metric-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .metric-item svg {
      width: 13px;
      height: 13px;
      flex-shrink: 0;
    }
    .sep { color: rgba(255, 255, 255, 0.16); }
    .actions {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }
    .icon-btn {
      height: 32px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .icon-btn:hover:not(:disabled) { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .icon-btn:active:not(:disabled) { transform: scale(0.95); }
    .icon-btn:disabled { opacity: 0.35; cursor: default; }
    .icon-btn svg { width: 16px; height: 16px; }
    .slots {
      background: #0A0A0A;
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 6px;
      padding: 4px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
    }
    .slot-row {
      height: 32px;
      border-radius: 5px;
      padding: 0 4px 0 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      transition: background 120ms;
    }
    .slot-row:hover { background: #141414; }
    .slot-main {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: none;
      background: transparent;
      color: rgba(255, 255, 255, 0.9);
      font-size: 11px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      text-align: left;
    }
    .slot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .slot-stats {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      margin-left: 2px;
      font-size: 10px;
      color: rgba(255, 255, 255, 0.55);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .slot-stat {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .slot-stat svg { width: 11px; height: 11px; flex-shrink: 0; }
    .slot-stopped { font-size: 10px; color: rgba(255, 255, 255, 0.35); flex-shrink: 0; }
    .slot-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .dot { width: 7px; height: 7px; border-radius: 9999px; flex-shrink: 0; }
    .dot-on { background: #34d399; }
    .dot-off { background: rgba(255, 255, 255, 0.25); }
    .mini-btn {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .mini-btn:hover:not(:disabled) { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .mini-btn:disabled { opacity: 0.32; cursor: default; }
    .mini-btn svg { width: 13px; height: 13px; }
    .quit-btn {
      width: 100%;
      height: 32px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: #fb7185;
      font-size: 11px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .quit-btn:hover { background: rgba(244, 63, 94, 0.14); border-color: rgba(244, 63, 94, 0.35); }
    .quit-btn:active { transform: scale(0.98); }
    .quit-btn svg { width: 16px; height: 16px; }
    .confirm-overlay {
      position: fixed;
      inset: 0;
      background: rgba(10, 10, 10, 0.78);
      backdrop-filter: blur(4px);
      border-radius: 6px;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 14px;
      z-index: 20;
    }
    .confirm-overlay.open { display: flex; }
    .confirm-card {
      width: 100%;
      background: #141414;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 6px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      text-align: center;
    }
    .confirm-title {
      font-size: 12px;
      font-weight: 600;
      color: #fff;
    }
    .confirm-sub {
      font-size: 11px;
      color: rgba(255, 255, 255, 0.55);
      line-height: 1.35;
    }
    .confirm-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .confirm-cancel,
    .confirm-ok {
      height: 30px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .confirm-cancel {
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: rgba(255, 255, 255, 0.85);
    }
    .confirm-cancel:hover { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .confirm-ok {
      background: rgba(244, 63, 94, 0.16);
      border: 1px solid rgba(244, 63, 94, 0.35);
      color: #fb7185;
    }
    .confirm-ok:hover { background: rgba(244, 63, 94, 0.24); border-color: rgba(244, 63, 94, 0.55); }
    .confirm-cancel:active, .confirm-ok:active { transform: scale(0.97); }
    ::-webkit-scrollbar { width: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb {
      background-color: rgba(255, 255, 255, 0.16);
      border-radius: 9999px;
      border: 1.5px solid transparent;
      background-clip: padding-box;
    }
    ::-webkit-scrollbar-thumb:hover { background-color: rgba(255, 255, 255, 0.3); }
  </style>
</head>
<body>
  <div id="panel" class="panel">${renderInnerHtml(state, logoDataUrl)}</div>
  <div id="confirmOverlay" class="confirm-overlay">
    <div class="confirm-card">
      <div class="confirm-title">Encerrar o Midgard?</div>
      <div class="confirm-sub">Todas as contas em execução serão fechadas.</div>
      <div class="confirm-actions">
        <button class="confirm-cancel" data-action="close-confirm">Cancelar</button>
        <button class="confirm-ok" data-action="quit">Sair</button>
      </div>
    </div>
  </div>
  <script>
    const confirmOverlay = document.getElementById('confirmOverlay');
    function openConfirm() {
      if (confirmOverlay) confirmOverlay.classList.add('open');
    }
    function closeConfirm() {
      if (confirmOverlay) confirmOverlay.classList.remove('open');
    }
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target === confirmOverlay) {
        closeConfirm();
        return;
      }
      const btn = target.closest('[data-action]');
      if (!(btn instanceof HTMLElement) || btn.hasAttribute('disabled')) return;
      const action = btn.dataset.action;
      if (!action) return;
      if (action === 'open-confirm') {
        openConfirm();
        return;
      }
      if (action === 'close-confirm') {
        closeConfirm();
        return;
      }
      window.midgardTray.act(action, btn.dataset.slotId || undefined);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (confirmOverlay && confirmOverlay.classList.contains('open')) {
          closeConfirm();
          return;
        }
        window.midgardTray.close();
      }
    });
  </script>
</body>
</html>`;

  popup.webContents.once('did-finish-load', () => {
    trayReady = true;
    if (pendingState) {
      const next = pendingState;
      pendingState = null;
      updateTrayMenu(next);
    }
  });
  popup.once('ready-to-show', () => {
    if (!popup.isDestroyed()) {
      popup.show();
      popup.focus();
    }
  });
  popup.on('blur', () => {
    closeTrayMenu();
  });
  popup.on('closed', () => {
    if (trayWin === popup) {
      trayWin = null;
      trayReady = false;
      pendingState = null;
      lastStructureKey = '';
      lastMetricsKey = '';
      lastRenderedSlotCount = -1;
    }
  });

  void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}
