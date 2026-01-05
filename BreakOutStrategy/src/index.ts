import {
    FTODate,
    StrategyImplementation,
    TOptionType,
    TOptValue_number,
    TTradePositionType,
} from "forex-tester-custom-strategy-api-test";

// ========================================================================
// Constantes de Tiempo (NY Time)
// ========================================================================
const NY_TIMEZONE_OFFSET_HOURS = 0; 

// INICIO DEL DÍA DE TRADING Y RANGO DE ACUMULACIÓN: 18:00 NY
const TRADING_DAY_START_HOUR = 18;
const TRADING_DAY_START_MINUTE = 0;

// FIN DE ACUMULACIÓN / INICIO DE LA VENTANA DE ENTRADA: 9:30 NY
const ENTRY_WINDOW_START_HOUR = 9;
const ENTRY_WINDOW_START_MINUTE = 30; 

// FIN DE LA VENTANA DE ENTRADA: 15:00 NY
const ENTRY_WINDOW_END_HOUR = 15;
const ENTRY_WINDOW_END_MINUTE = 0;

// HORA DE CIERRE FORZADO DIARIO: 16:55 NY (AJUSTADO SEGÚN SOLICITUD)
const DAILY_CLOSE_HOUR = 15;
const DAILY_CLOSE_MINUTE = 50;
// ========================================================================

export default class PreNYRangeStrategy extends StrategyImplementation {
    // Parámetros de la estrategia (Inputs)
    public FilterPercent!: TOptValue_number;
    public SLRNNNAtio!: TOptValue_number;
    public TPRatio!: TOptValue_number;
    public MagicNumber!: TOptValue_number;
    public LotSize!: TOptValue_number;

    // Variables de estado persistentes
    private lastBarTime!: FTODate;
    private rangeHigh: number = 0;
    private rangeLow: number = 0;
    private finalRangeHigh: number | null = null;
    private finalRangeLow: number | null = null;
    private rangeSize: number | null = null;
    private hasTriedEntryToday: boolean = false; 
    private rangeFinalized: boolean = false; 
    private closeExecuted: boolean = false; 
    private overnightCloseExecuted: boolean = false; 

    public Init() {
        this.api.setStrategyShortName("Pre-NY Range Breakout");
        this.api.setStrategyDescription(
            `Accumulates range from 18:00 to 9:30 NY. Closes open positions at ${DAILY_CLOSE_HOUR}:${DAILY_CLOSE_MINUTE} NY and checks for overnight closure at 18:00 NY.`
        );

        this.FilterPercent = this.api.createTOptValue_number(0.00); 
        this.SLRNNNAtio = this.api.createTOptValue_number(0.40); 
        this.TPRatio = this.api.createTOptValue_number(0.60); 
        this.MagicNumber = this.api.createTOptValue_number(987654);
        this.LotSize = this.api.createTOptValue_number(0.1);

        this.api.RegOption("Range Size Filter (%)", TOptionType.DOUBLE, this.FilterPercent); 
        this.api.RegOption("SL Ratio to Range", TOptionType.DOUBLE, this.SLRNNNAtio);
        this.api.RegOption("TP Ratio to Range", TOptionType.DOUBLE, this.TPRatio);
        this.api.RegOption("Magic Number", TOptionType.INTEGER, this.MagicNumber);
        this.api.RegOption("Lot size", TOptionType.DOUBLE, this.LotSize);

        this.rangeHigh = 0;
        this.rangeLow = 0;
        this.finalRangeHigh = null;
        this.finalRangeLow = null;
        this.rangeSize = null;
        this.hasTriedEntryToday = false; 
        this.rangeFinalized = false; 
        this.closeExecuted = false; 
        this.overnightCloseExecuted = false; 

        this.lastBarTime = this.api.createFTODate(0);
    }
    
    // Función auxiliar para colocar posición (Retorna true si la orden es exitosa)
    private placePosition(
        positionType: TTradePositionType,
        magicNumber: number = 0,
        stopLoss: number = 0,
        takeProfit: number = 0,
        entryPrice: number 
    ): boolean { 
        
        const ticket = this.api.PlaceOrder(
            this.api.Symbol(),
            positionType,
            entryPrice, 
            this.LotSize.value,
            stopLoss, 
            takeProfit,
            "PreNYRangeStrategy",
            magicNumber
        );
        if (ticket === null) {
            console.log(
                `Position ${
                    TTradePositionType[positionType]
                } FAILED with error #${this.api.GetLastError()}`
            );
            return false;
        } else {
             console.log(`ORDER PLACED SUCCESSFULLY: ${TTradePositionType[positionType]} at ${entryPrice.toFixed(5)} with SL=${stopLoss.toFixed(5)} TP=${takeProfit.toFixed(5)}`);
             return true;
        }
    }

    // FUNCIÓN: Cierra cualquier posición activa con el MagicNumber
    private closeActivePosition(): boolean {
        let closed = false;
        for (let i = 0; i < this.api.GetActiveOrderCount(); i++) {
            if (
                this.api.SelectOrder(i, 0, 0) &&
                this.api.GetOrderMagicNumber() === this.MagicNumber.value
            ) {
                const orderType = this.api.GetOrderType();
                const ticket = this.api.GetOrderTicket();
                const closePrice = this.api.Close(0); 
                
                // Cierre sin precio, ya corregido
                if (this.api.CloseOrder(ticket)) { 
                     console.log(`FORCED CLOSE: Order #${ticket} (${TTradePositionType[orderType]}) closed successfully at ${closePrice.toFixed(5)} due to time limit/overnight check.`);
                     closed = true;
                } else {
                    console.log(`FORCED CLOSE FAILED for Order #${ticket}. Error: ${this.api.GetLastError()}`);
                }
            }
        }
        return closed; 
    }
    
    // Función auxiliar para convertir tiempo a minutos
    private timeToMinute(h: number, m: number) {
        return h * 60 + m;
    }


    public OnTick() {
        // 0. Control de barra duplicada
        const currentTime = this.api.Time(0);
        if (currentTime.valueOf() === this.lastBarTime.valueOf()) {
            return;
        }
        this.lastBarTime = currentTime;

        // 1. Obtener datos y objetos de tiempo
        const close1 = this.api.Close(1);
        const high1 = this.api.High(1);
        const low1 = this.api.Low(1);

        const date0 = this.api.Time(0) as any; 
        const date1 = this.api.Time(1) as any; 

        // === CÁLCULO DE TIEMPO ===
        const barHourBroker = date1.hour();
        const barMinuteBroker = date1.minute();
        const barHourNY = barHourBroker + NY_TIMEZONE_OFFSET_HOURS;
        const barMinuteNY = barMinuteBroker;
        
        const currentTimeHourNY = date0.hour() + NY_TIMEZONE_OFFSET_HOURS;
        const currentTimeMinuteNY = date0.minute();
        const currentTimeMins = this.timeToMinute(currentTimeHourNY, currentTimeMinuteNY);
        
        const barTimeMins = this.timeToMinute(barHourNY, barMinuteNY);
        
        // Minutos de los puntos clave
        const tradingDayStartMins = this.timeToMinute(TRADING_DAY_START_HOUR, TRADING_DAY_START_MINUTE); // 18:00
        const entryWindowStartMins = this.timeToMinute(ENTRY_WINDOW_START_HOUR, ENTRY_WINDOW_START_MINUTE); // 9:30
        const entryWindowEndMins = this.timeToMinute(ENTRY_WINDOW_END_HOUR, ENTRY_WINDOW_END_MINUTE); // 15:00
        const dailyCloseMins = this.timeToMinute(DAILY_CLOSE_HOUR, DAILY_CLOSE_MINUTE); // 16:55
        // =========================

        // 2. Manejo del cambio de Día de Trading (18:00 NY) y Reseteo
        
        const prevBarHourNY = date1.hour() + NY_TIMEZONE_OFFSET_HOURS;
        const prevBarMinuteNY = date1.minute();
        const prevBarTimeMins = this.timeToMinute(prevBarHourNY, prevBarMinuteNY);

        // Detectar si la barra actual (date0) cruza el límite de las 18:00 NY.
        const isTradingDayReset = prevBarTimeMins < tradingDayStartMins && currentTimeMins >= tradingDayStartMins;
        
        if (isTradingDayReset) {
            this.rangeHigh = 0;
            this.rangeLow = 0;
            this.finalRangeHigh = null;
            this.finalRangeLow = null;
            this.rangeSize = null;
            this.hasTriedEntryToday = false; 
            this.rangeFinalized = false; 
            this.closeExecuted = false; 
            this.overnightCloseExecuted = false; 
            console.log("========== Nuevo Ciclo de Trading (18:00 NY): Rango Reiniciado ==========");
        }
        
        // 2.1 Cierre Forzado al Inicio del Día de Trading (18:00 NY) - CIERRE DE EMERGENCIA
        // Se ejecuta si estamos en el tick de reseteo Y aún no se ha chequeado hoy.
        if (isTradingDayReset && !this.overnightCloseExecuted) {
             if (this.closeActivePosition()) {
                console.log("OVERNIGHT CLOSE CHECK (18:00 NY): Position found and closed due to safety check.");
            } else {
                console.log("OVERNIGHT CLOSE CHECK (18:00 NY): No positions found.");
            }
            this.overnightCloseExecuted = true;
        }

        // 3. Acumulación (Ocurre fuera del horario de 9:30 NY a 18:00 NY)
        const isTradingHours = barTimeMins >= entryWindowStartMins && barTimeMins < tradingDayStartMins;
        const inAccumulationSession1 = !isTradingHours;

        if (inAccumulationSession1) {
            if (!this.rangeFinalized) { 
                 if (this.rangeHigh === 0) {
                    this.rangeHigh = high1;
                    this.rangeLow = low1;
                } else {
                    this.rangeHigh = Math.max(this.rangeHigh, high1);
                    this.rangeLow = Math.min(this.rangeLow, low1);
                }
            }
        }
        
        // 4. Finalización del Rango (Se dispara EXACTAMENTE cuando la barra de 9:30 NY inicia)
        const isTimeForFinalization = currentTimeMins === entryWindowStartMins;

        if (isTimeForFinalization && !this.rangeFinalized) {
            
            const currentRangeSize = this.rangeHigh - this.rangeLow;
            this.rangeFinalized = true; 
            
            if (currentRangeSize <= 0) { 
                 this.finalRangeHigh = null;
                 this.finalRangeLow = null;
                 this.rangeSize = null;
                 console.log(`Range invalid (Size <= 0, ${currentRangeSize.toFixed(5)}). No entry will be attempted.`);
                 
            } else {
                this.finalRangeHigh = this.rangeHigh;
                this.finalRangeLow = this.rangeLow;
                this.rangeSize = currentRangeSize;
                console.log(`Range Ready: Size=${this.rangeSize.toFixed(5)}, High=${this.finalRangeHigh.toFixed(5)}, Low=${this.finalRangeLow.toFixed(5)}`);
            }
        }
        
        // 5. Ejecución de la Estrategia (Entrada)
        
        const inEntryWindow = currentTimeMins >= entryWindowStartMins && currentTimeMins <= entryWindowEndMins; 

        // --- DEBUG DE BANDERAS DE ENTRADA ---
        console.log(`DEBUG FLAGS at ${currentTimeHourNY}:${currentTimeMinuteNY}: Finalized=${this.rangeFinalized}, Size=${this.rangeSize !== null}, Tried=${this.hasTriedEntryToday}, InWindow=${inEntryWindow}`);
        // -------------------------------------
        
        if (this.rangeFinalized && this.rangeSize !== null && !this.hasTriedEntryToday && inEntryWindow) {
            
            const range = this.rangeSize;
            const finalHigh = this.finalRangeHigh!; 
            const finalLow = this.finalRangeLow!;
            
            const entryPrice = close1; 
            const slPoints = range * this.SLRNNNAtio.value; 
            const tpPoints = range * this.TPRatio.value;   

            console.log(`--- DEBUG ENTRY CHECK at ${currentTimeHourNY}:${currentTimeMinuteNY} ---`);

            // Entrada Larga
            if (close1 > finalHigh) {
                
                const slLevel = entryPrice - slPoints; 
                const tpLevel = entryPrice + tpPoints; 

                if (tpLevel > entryPrice && slLevel < entryPrice) {
                    console.log(`!!! LONG SIGNAL at ${currentTimeHourNY}:${currentTimeMinuteNY}: Close ${close1.toFixed(5)} > Range High ${finalHigh.toFixed(5)}.`);
                    
                    if (this.placePosition(TTradePositionType.BUY, this.MagicNumber.value, slLevel, tpLevel, entryPrice)) { 
                        this.hasTriedEntryToday = true;
                    }
                } else {
                     console.log(`LONG ENTRY BLOCKED: TP/SL levels are invalid relative to Entry Price.`);
                }
            }
            
            // Entrada Corta
            else if (close1 < finalLow) {
                
                const slLevel = entryPrice + slPoints; 
                const tpLevel = entryPrice - tpPoints; 
                
                if (slLevel > entryPrice && tpLevel < entryPrice) {
                    console.log(`!!! SHORT SIGNAL at ${currentTimeHourNY}:${currentTimeMinuteNY}: Close ${close1.toFixed(5)} < Range Low ${finalLow.toFixed(5)}.`);
                    
                    if (this.placePosition(TTradePositionType.SELL, this.MagicNumber.value, slLevel, tpLevel, entryPrice)) { 
                        this.hasTriedEntryToday = true;
                    }
                } else {
                    console.log(`SHORT ENTRY BLOCKED: TP/SL levels are invalid relative to Entry Price.`);
                }
            }
        } 
        
        // 6. Bloqueo de entrada si la ventana de trading ya cerró (15:00 NY)
        const isEndOfTradingWindow = currentTimeMins > entryWindowEndMins && currentTimeMins < tradingDayStartMins;
        
        if (isEndOfTradingWindow) { 
            if (!this.hasTriedEntryToday) {
                console.log(`Time window closed at 15:00 NY. No entry today.`);
                this.hasTriedEntryToday = true; 
            }
        }
        
        // =============================================================
        // 7. CIERRE FORZADO DIARIO (A LAS 16:55 NY)
        // =============================================================
        const isTimeForDailyClose = currentTimeMins === dailyCloseMins;

        // Cierra la posición activa si es 16:55 NY y no se ha ejecutado el cierre.
        if (isTimeForDailyClose && !this.closeExecuted) {
            
            if (this.closeActivePosition()) {
                console.log(`DAILY CLOSE (16:55 NY): Position closed due to end-of-day rule.`);
                this.closeExecuted = true; 
            } else {
                console.log("DAILY CLOSE (16:55 NY): No open positions found to close.");
                this.closeExecuted = true; 
            }
        }
    }
}