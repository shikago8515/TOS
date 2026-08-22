<template>
  <svg
    class="tos-operations-illustration"
    viewBox="0 0 720 520"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="tos-dashboard" x1="118" y1="146" x2="570" y2="390" gradientUnits="userSpaceOnUse">
        <stop stop-color="#FFFFFF" />
        <stop offset="1" stop-color="#F7FAFF" />
      </linearGradient>
      <linearGradient id="tos-header" x1="120" y1="142" x2="568" y2="142" gradientUnits="userSpaceOnUse">
        <stop stop-color="#315FD5" />
        <stop offset="0.58" stop-color="#4F7CF7" />
        <stop offset="1" stop-color="#19A49A" />
      </linearGradient>
      <linearGradient id="tos-teal-shirt" x1="478" y1="300" x2="548" y2="374" gradientUnits="userSpaceOnUse">
        <stop stop-color="#23B8A9" />
        <stop offset="1" stop-color="#0F8F87" />
      </linearGradient>
      <linearGradient id="tos-blue-shirt" x1="127" y1="298" x2="203" y2="382" gradientUnits="userSpaceOnUse">
        <stop stop-color="#5D88FA" />
        <stop offset="1" stop-color="#315FD5" />
      </linearGradient>
      <filter id="tos-shadow" x="62" y="96" width="552" height="342" filterUnits="userSpaceOnUse">
        <feDropShadow dx="0" dy="18" stdDeviation="16" flood-color="#315FD5" flood-opacity="0.18" />
      </filter>
      <filter id="tos-float-shadow" x="0" y="0" width="720" height="520" filterUnits="userSpaceOnUse">
        <feDropShadow dx="0" dy="10" stdDeviation="9" flood-color="#315FD5" flood-opacity="0.15" />
      </filter>
      <clipPath id="tos-dashboard-clip">
        <rect x="105" y="132" width="482" height="278" rx="17" />
      </clipPath>
    </defs>

    <ellipse cx="349" cy="466" rx="248" ry="24" fill="#BFD0F7" fill-opacity="0.42" />

    <g class="illustration-flow" opacity="0.9">
      <path d="M141 102H248C264 102 274 113 274 128V138" stroke="#8CAAF4" stroke-width="2" stroke-dasharray="5 7" />
      <path d="M578 104V112C578 121 571 128 562 128H552" stroke="#8CAAF4" stroke-width="2" stroke-dasharray="5 7" />
      <circle cx="274" cy="127" r="4" fill="#4F7CF7" />
      <circle cx="552" cy="128" r="4" fill="#19A49A" />
    </g>

    <g transform="translate(0 -22)">
      <g class="floating-card floating-card--document" filter="url(#tos-float-shadow)">
        <rect x="54" y="44" width="150" height="90" rx="13" fill="white" />
        <rect x="54" y="44" width="150" height="25" rx="13" fill="#4F7CF7" />
        <path d="M54 57C54 49.82 59.82 44 67 44H191C198.18 44 204 49.82 204 57V69H54V57Z" fill="#4F7CF7" />
        <circle cx="69" cy="56.5" r="3" fill="#BFD0FF" />
        <circle cx="79" cy="56.5" r="3" fill="#D9E4FF" />
        <rect x="72" y="82" width="49" height="7" rx="3.5" fill="#C8D6F7" />
        <rect x="72" y="96" width="88" height="6" rx="3" fill="#E2E9F9" />
        <rect x="72" y="109" width="68" height="6" rx="3" fill="#E2E9F9" />
        <path d="M171 83L179 91L191 77" stroke="#15A398" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    </g>

    <g transform="translate(0 -28)">
      <g class="floating-card floating-card--shipment" filter="url(#tos-float-shadow)">
        <rect x="501" y="48" width="154" height="95" rx="14" fill="white" />
        <rect x="519" y="67" width="54" height="10" rx="5" fill="#315FD5" fill-opacity="0.9" />
        <rect x="519" y="86" width="87" height="6" rx="3" fill="#CBD8F6" />
        <rect x="519" y="99" width="67" height="6" rx="3" fill="#E0E8F8" />
        <path d="M614 78H636L645 91V109H611V82C611 79.79 612.79 78 614 78Z" fill="#E8F0FF" />
        <path d="M615 83H631L638 91H615V83Z" fill="#8DB1FA" />
        <circle cx="621" cy="110" r="6" fill="#315FD5" />
        <circle cx="638" cy="110" r="6" fill="#0F8F87" />
        <text x="519" y="124" fill="#6C7FA8" font-size="9" font-weight="700" letter-spacing="1.3">SHIPMENT READY</text>
      </g>
    </g>

    <g filter="url(#tos-shadow)">
      <rect x="105" y="132" width="482" height="278" rx="17" fill="url(#tos-dashboard)" />
      <g clip-path="url(#tos-dashboard-clip)">
        <rect x="105" y="132" width="482" height="48" fill="url(#tos-header)" />
        <rect x="105" y="180" width="86" height="230" fill="#F1F5FD" />
      </g>
      <rect x="105.75" y="132.75" width="480.5" height="276.5" rx="16.25" stroke="#B9CAF2" stroke-width="1.5" />
    </g>

    <g class="dashboard-header">
      <rect x="124" y="146" width="23" height="20" rx="6" fill="white" fill-opacity="0.2" />
      <path d="M130 151H141M135.5 151V155M139 160H146" stroke="white" stroke-width="1.8" stroke-linecap="round" />
      <circle cx="130" cy="151" r="1.6" fill="white" />
      <circle cx="141" cy="151" r="1.6" fill="white" />
      <circle cx="134" cy="160" r="5" stroke="white" stroke-width="1.8" />
      <text x="156" y="160" fill="white" font-size="15" font-weight="800" letter-spacing="0.6">TOS OPERATIONS</text>
      <circle cx="544" cy="156" r="4" fill="#FFD073" />
      <circle cx="558" cy="156" r="4" fill="#9FE5D9" />
      <circle cx="572" cy="156" r="4" fill="#D5E2FF" />
    </g>

    <g class="dashboard-navigation">
      <rect x="119" y="197" width="58" height="24" rx="7" fill="#DDE7FC" />
      <circle cx="131" cy="209" r="4" fill="#4F7CF7" />
      <rect x="140" y="206" width="24" height="6" rx="3" fill="#6C8CDA" />
      <circle cx="131" cy="240" r="4" fill="#9DB1D9" />
      <rect x="140" y="237" width="28" height="6" rx="3" fill="#B4C3E0" />
      <circle cx="131" cy="271" r="4" fill="#9DB1D9" />
      <rect x="140" y="268" width="21" height="6" rx="3" fill="#B4C3E0" />
      <circle cx="131" cy="302" r="4" fill="#9DB1D9" />
      <rect x="140" y="299" width="30" height="6" rx="3" fill="#B4C3E0" />
    </g>

    <g class="dashboard-content">
      <text x="210" y="207" fill="#263C68" font-size="12" font-weight="800">今日业务进度</text>
      <text x="210" y="222" fill="#8A9BBC" font-size="8.5" font-weight="600">Orders · Documents · Automation</text>

      <g>
        <rect x="210" y="238" width="102" height="54" rx="10" fill="#EEF3FF" />
        <circle cx="231" cy="259" r="11" fill="#DCE7FF" />
        <path d="M226 254H236V265H226V254Z" stroke="#4F7CF7" stroke-width="1.7" />
        <text x="250" y="258" fill="#8B9ABA" font-size="8">待处理订单</text>
        <text x="250" y="276" fill="#263C68" font-size="18" font-weight="800">128</text>
      </g>
      <g>
        <rect x="321" y="238" width="102" height="54" rx="10" fill="#ECFAF7" />
        <circle cx="342" cy="259" r="11" fill="#D6F2EC" />
        <path d="M337 260L341 264L348 253" stroke="#0F8F87" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        <text x="361" y="258" fill="#829F9B" font-size="8">自动化完成</text>
        <text x="361" y="276" fill="#195D59" font-size="18" font-weight="800">96%</text>
      </g>
      <g>
        <rect x="432" y="238" width="132" height="54" rx="10" fill="#FFF8E8" />
        <circle cx="453" cy="259" r="11" fill="#FBEAC1" />
        <path d="M447 259H459M453 253V265" stroke="#D89424" stroke-width="2" stroke-linecap="round" />
        <text x="472" y="258" fill="#A28B61" font-size="8">今日节省工时</text>
        <text x="472" y="276" fill="#7C5A19" font-size="18" font-weight="800">42.5h</text>
      </g>

      <rect x="210" y="304" width="224" height="84" rx="10" fill="#FAFCFF" stroke="#E4EAF7" />
      <text x="224" y="323" fill="#536A98" font-size="9" font-weight="700">订单流转趋势</text>
      <path d="M224 370H421" stroke="#E6ECF8" />
      <path d="M224 350H421" stroke="#EEF2FA" />
      <path d="M224 333H421" stroke="#EEF2FA" />
      <path class="trend-line" d="M225 365C250 360 261 349 281 354C301 359 315 337 337 344C359 351 370 322 392 331C404 336 411 328 421 319" stroke="#4F7CF7" stroke-width="3" stroke-linecap="round" />
      <path d="M225 365C250 360 261 349 281 354C301 359 315 337 337 344C359 351 370 322 392 331C404 336 411 328 421 319V370H225V365Z" fill="#4F7CF7" fill-opacity="0.08" />
      <circle cx="392" cy="331" r="4" fill="#4F7CF7" stroke="white" stroke-width="2" />

      <rect x="446" y="304" width="118" height="84" rx="10" fill="#FAFCFF" stroke="#E4EAF7" />
      <text x="459" y="323" fill="#536A98" font-size="9" font-weight="700">流程状态</text>
      <rect x="460" y="354" width="10" height="20" rx="4" fill="#C9D8FA" />
      <rect x="477" y="343" width="10" height="31" rx="4" fill="#AFC4F7" />
      <rect x="494" y="334" width="10" height="40" rx="4" fill="#789AF2" />
      <rect x="511" y="326" width="10" height="48" rx="4" fill="#4F7CF7" />
      <rect x="528" y="339" width="10" height="35" rx="4" fill="#19A49A" />
    </g>

    <g class="worker worker--left">
      <ellipse cx="166" cy="465" rx="44" ry="9" fill="#9EB6EA" fill-opacity="0.45" />
      <circle cx="166" cy="276" r="17" fill="#F0B28F" />
      <path d="M148 273C149 253 180 250 184 273C174 268 164 267 148 273Z" fill="#203664" />
      <path d="M170 271C172 270 175 270 177 272" stroke="#203664" stroke-width="1.4" stroke-linecap="round" />
      <circle cx="174" cy="276" r="1.5" fill="#203664" />
      <path d="M171 282C173 284 176 284 178 281" stroke="#B66C58" stroke-width="1.5" stroke-linecap="round" />
      <path d="M159 286V298C164 302 171 302 176 297V286Z" fill="#E7A47F" />
      <path d="M150 295C160 288 176 289 184 299C190 309 194 326 198 343L168 359L138 338L140 308C141 302 144 298 150 295Z" fill="url(#tos-blue-shirt)" />
      <path d="M155 293L166 303L178 293" stroke="#CFE0FF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M182 303C193 311 201 320 211 326C221 323 232 315 241 309" stroke="#F0B28F" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M240 309C246 306 252 303 258 299" stroke="#F0B28F" stroke-width="8" stroke-linecap="round" />
      <path d="M145 307C139 316 135 324 128 331" stroke="#F0B28F" stroke-width="10" stroke-linecap="round" />
      <path d="M150 349C151 370 148 399 144 418L136 451" stroke="#203664" stroke-width="17" stroke-linecap="round" />
      <path d="M176 350C176 371 179 398 183 416L195 451" stroke="#2D4B87" stroke-width="17" stroke-linecap="round" />
      <path d="M122 458H145" stroke="#172B56" stroke-width="10" stroke-linecap="round" />
      <path d="M190 458H214" stroke="#172B56" stroke-width="10" stroke-linecap="round" />
      <rect x="113" y="335" width="28" height="40" rx="4" fill="#E8AC36" />
      <path d="M120 336V329C120 321 134 321 134 329V336" stroke="#B67D1D" stroke-width="3" />
      <circle cx="128" cy="331" r="5" fill="#F0B28F" />
    </g>

    <g class="worker worker--right" transform="translate(12 0)">
      <ellipse cx="522" cy="465" rx="50" ry="9" fill="#9EB6EA" fill-opacity="0.45" />
      <path d="M499 272C498 253 507 243 522 243C538 243 545 255 542 276L540 289C537 295 531 298 524 297L509 297C501 295 497 289 498 281L499 272Z" fill="#32353B" />
      <ellipse cx="520" cy="272" rx="14" ry="19" fill="#F1B794" />
      <path d="M505 260C510 249 523 246 534 251C539 254 541 260 541 268C533 263 525 261 516 262L505 266V260Z" fill="#32353B" />
      <path d="M502 262C500 271 501 283 506 291L511 294V259L502 262Z" fill="#32353B" />
      <path d="M532 258L541 266V282C540 289 535 294 529 296L531 279L532 258Z" fill="#32353B" />
      <path d="M513 286V299C517 303 523 303 527 298V285Z" fill="#E8A985" />
      <path d="M501 296C511 290 529 291 537 302C543 313 546 331 548 351C532 357 507 357 489 351L492 309C493 302 496 299 501 296Z" fill="url(#tos-blue-shirt)" />
      <path d="M507 295C512 301 525 302 531 295" stroke="#AFC8FF" stroke-width="3" stroke-linecap="round" />
      <path d="M497 307C487 313 477 324 467 331" stroke="url(#tos-blue-shirt)" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M467 331C458 330 451 328 443 325" stroke="#F1B794" stroke-width="9" stroke-linecap="round" />
      <path d="M536 307C543 320 545 335 540 350" stroke="url(#tos-blue-shirt)" stroke-width="14" stroke-linecap="round" />
      <path d="M490 349C505 353 532 354 547 349L542 408C529 413 508 413 496 408L490 349Z" fill="#3A3C43" />
      <path d="M507 407C507 424 505 439 504 452" stroke="#F1B794" stroke-width="11" stroke-linecap="round" />
      <path d="M531 407C531 424 533 439 533 452" stroke="#F1B794" stroke-width="11" stroke-linecap="round" />
      <path d="M503 449C500 455 494 458 485 459C481 459 479 461 482 463H501C506 460 507 455 503 449Z" fill="#315FD5" />
      <path d="M533 449C538 452 540 457 537 463H524C523 458 526 453 533 449Z" fill="#315FD5" />
      <g transform="rotate(-8 453 312)">
        <rect x="427" y="280" width="51" height="64" rx="5" fill="white" stroke="#B7C8ED" />
        <rect x="437" y="292" width="31" height="5" rx="2.5" fill="#6F91E8" />
        <rect x="437" y="305" width="25" height="4" rx="2" fill="#D3DEF4" />
        <rect x="437" y="316" width="29" height="4" rx="2" fill="#D3DEF4" />
        <path d="M438 331L444 336L467 318" stroke="#0F8F87" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      </g>
      <circle cx="443" cy="325" r="5" fill="#F1B794" />
    </g>

    <g class="cargo-boxes">
      <path d="M574 397L610 379L647 397L610 417L574 397Z" fill="#F4C45E" />
      <path d="M574 397L610 417V458L574 438V397Z" fill="#DDA53A" />
      <path d="M647 397L610 417V458L647 437V397Z" fill="#EDB84D" />
      <path d="M610 379V417" stroke="#FFF0C1" stroke-width="4" />
      <path d="M601 424L619 434" stroke="#B67D1D" stroke-width="3" stroke-linecap="round" />

      <path d="M59 401L87 387L116 401L87 417L59 401Z" fill="#72A1FA" />
      <path d="M59 401L87 417V452L59 436V401Z" fill="#3C6FDD" />
      <path d="M116 401L87 417V452L116 436V401Z" fill="#5C88EC" />
      <path d="M87 387V417" stroke="#CFE0FF" stroke-width="3" />
    </g>
  </svg>
</template>

<style scoped>
.tos-operations-illustration {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

.floating-card {
  transform-box: fill-box;
  transform-origin: center;
  animation: float-card 5.6s ease-in-out infinite;
}

.floating-card--shipment {
  animation-delay: -2.8s;
}

.trend-line {
  stroke-dasharray: 260;
  stroke-dashoffset: 260;
  animation: draw-trend 2.2s 0.4s ease forwards;
}

.illustration-flow path {
  animation: flow-dash 9s linear infinite;
}

@keyframes float-card {
  0%,
  100% {
    transform: translateY(0);
  }

  50% {
    transform: translateY(-8px);
  }
}

@keyframes draw-trend {
  to {
    stroke-dashoffset: 0;
  }
}

@keyframes flow-dash {
  to {
    stroke-dashoffset: -72;
  }
}

@media (prefers-reduced-motion: reduce) {
  .floating-card,
  .trend-line,
  .illustration-flow path {
    animation: none;
  }

  .trend-line {
    stroke-dashoffset: 0;
  }
}

/* Code-native TOS operations artwork; no bitmap asset is required. */
</style>
