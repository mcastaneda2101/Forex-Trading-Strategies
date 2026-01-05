import {
    FTODate,
    StrategyImplementation,
    TOptionType,
    TOptValue_number,
    TTradePositionType,
} from "forex-tester-custom-strategy-api-test";

// ========================================================================
// Configuración de Tiempos (NY Time - UTC-5)
// ========================================================================
const OPEN_HOUR = 20;   // 8:00 PM NY
const OPEN_MINUTE = 0;

const CLOSE_HOUR = 5;   // 5:00 AM NY
const CLOSE_MINUTE = 0;

// Configuración NASDAQ ($10/punto por lote estándar)
// Basado en tu configuración: 0.1 lotes = $1/punto
const NASDAQ_VALUE_PER_POINT_PER_LOT = 10.0;
// ========================================================================

export default class TimeBasedStrategy extends StrategyImplementation {
    // Parámetros de Entrada (Parametrizables desde la UI)
    public RiskPercent!: TOptValue_number;
    public FixedSLPoints!: TOptValue_number;
    public MagicNumber!: TOptValue_number;

    // Variables de Estado
    private lastBarTime!: FTODate;
    private openedInCurrentCycle: boolean = false;
    private closedInCurrentCycle: boolean = false;

    public Init() {
        this.api.setStrategyShortName("Night Session NASDAQ");
        this.api.setStrategyDescription("Abre a las 20:00 y cierra a las 05:00 NY. SL y Riesgo ajustables.");

        // Inicialización de valores por defecto
        this.RiskPercent = this.api.createTOptValue_number(1.0);     // 1% por defecto
        this.FixedSLPoints = this.api.createTOptValue_number(125.0); // 125 puntos por defecto
        this.MagicNumber = this.api.createTOptValue_number(123456);

        // Registro de opciones para que aparezcan en Forex Tester
        this.api.RegOption("Riesgo por Operación (%)", TOptionType.DOUBLE, this.RiskPercent);
        this.api.RegOption("Stop Loss (Puntos)", TOptionType.DOUBLE, this.FixedSLPoints);
        this.api.RegOption("Magic Number", TOptionType.INTEGER, this.MagicNumber);

        this.lastBarTime = this.api.createFTODate(0);
    }

    private timeToMinute(h: number, m: number) {
        return h * 60 + m;
    }

    private closeAllPositions(): void {
        for (let i = this.api.GetActiveOrderCount() - 1; i >= 0; i--) {
            if (
                this.api.SelectOrder(i, 0, 0) &&
                this.api.GetOrderSymbol() === this.api.Symbol() &&
                this.api.GetOrderMagicNumber() === this.MagicNumber.value
            ) {
                this.api.CloseOrder(this.api.GetOrderTicket());
            }
        }
    }

    private openPosition(type: TTradePositionType): void {
        const balance = this.api.GetAccountBalance();
        const riskAmount = balance * (this.RiskPercent.value / 100);
        
        // Usamos el valor parametrizado del Stop Loss
        const slPoints = this.FixedSLPoints.value;

        // Cálculo de lotaje: Riesgo / (SL * Valor del punto)
        const denominator = slPoints * NASDAQ_VALUE_PER_POINT_PER_LOT;
        
        if (denominator <= 0) {
            console.log("Error: SL debe ser mayor a 0.");
            return;
        }

        const lotSizeValue = riskAmount / denominator;
        const finalLotSize = Math.max(0.01, Math.round(lotSizeValue * 100) / 100);

        const entryPrice = this.api.Close(0);
        
        // Calculamos el nivel de precio del SL según el tipo de orden
        let slLevel = (type === TTradePositionType.BUY) 
            ? entryPrice - slPoints 
            : entryPrice + slPoints;

        const ticket = this.api.PlaceOrder(
            this.api.Symbol(),
            type,
            entryPrice,
            finalLotSize,
            slLevel,
            0, // TP en 0 (cierre por tiempo)
            "NightTrade",
            this.MagicNumber.value
        );

        if (ticket !== null) {
            console.log(`[ENTRY] ${TTradePositionType[type]} | Lotes: ${finalLotSize.toFixed(2)} | SL: ${slPoints} pts | Riesgo: ${this.RiskPercent.value}%`);
        }
    }

    public OnTick() {
        const currentTime = this.api.Time(0);
        if (currentTime.valueOf() === this.lastBarTime.valueOf()) return;
        this.lastBarTime = currentTime;

        const date0 = this.api.Time(0) as any;
        const date1 = this.api.Time(1) as any;

        const currentMins = this.timeToMinute(date0.hour(), date0.minute());
        const openMins = this.timeToMinute(OPEN_HOUR, OPEN_MINUTE);
        const closeMins = this.timeToMinute(CLOSE_HOUR, CLOSE_MINUTE);

        // --- LÓGICA DE RESET DE CICLO ---
        // Reseteamos a las 12:00 PM (mediodía) para prepararnos para la noche
        if (date0.hour() === 12 && date0.minute() === 0) {
            this.openedInCurrentCycle = false;
            this.closedInCurrentCycle = false;
        }

        // --- LÓGICA DE APERTURA (20:00 NY) ---
        if (currentMins >= openMins && !this.openedInCurrentCycle) {
            this.openPosition(TTradePositionType.BUY); // <--- Puedes cambiar a SELL aquí
            this.openedInCurrentCycle = true;
            this.closedInCurrentCycle = false; // Permitimos el cierre para la mañana siguiente
        }

        // --- LÓGICA DE CIERRE (05:00 NY) ---
        // Solo cerramos si ya pasó la hora y si hay una posición abierta hoy
        if (currentMins >= closeMins && currentMins < openMins && !this.closedInCurrentCycle && this.openedInCurrentCycle) {
            this.closeAllPositions();
            this.closedInCurrentCycle = true;
            console.log(`[EXIT] Sesión terminada a las 05:00 AM NY.`);
        }
    }
}