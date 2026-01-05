import {
    FTODate,
    StrategyImplementation,
    TOptionType,
    TOptValue_number,
    TTradePositionType,
} from "forex-tester-custom-strategy-api-test";

// ========================================================================
// Constantes de Tiempo (NY Time - UTC-5/US DST)
// ========================================================================
const NY_TIMEZONE_OFFSET_HOURS = 0; 

// IBB Period (9:30 a 10:30 NY)
const IBB_START_HOUR = 9;   
const IBB_START_MINUTE = 30; 
const IBB_END_HOUR = 10;    
const IBB_END_MINUTE = 30;   

// Hora de Expiración de la Ventana de Entrada (1:30 PM NY)
const ENTRY_EXPIRY_HOUR = 13;
const ENTRY_EXPIRY_MINUTE = 30;

// Hora de Cierre Forzado de la POSICIÓN (3:30 PM NY)
const DAILY_CLOSE_HOUR = 15;
const DAILY_CLOSE_MINUTE = 29;

// CONSTANTE CLAVE PARA NASDAQ (Basado en la configuración de $1/punto por 0.1 lotes)
// 1.0 lote estándar = $10.00 USD por cada punto entero de movimiento.
const NASDAQ_VALUE_PER_POINT_PER_LOT = 10.0;
// ========================================================================

export default class IBBStrategy extends StrategyImplementation {
    // Parámetros de la estrategia (Inputs)
    public FilterPercent!: TOptValue_number;
    public SLRNNNAtio!: TOptValue_number;
    public TPRatio!: TOptValue_number;
    public MagicNumber!: TOptValue_number;
    public RiskPercent!: TOptValue_number; 

    // Variables de estado persistentes
    private lastBarTime!: FTODate;
    private ibbHigh: number = 0;
    private ibbLow: number = 0;
    private finalIbbHigh: number | null = null;
    private finalIbbLow: number | null = null;
    private ibbRange: number | null = null;
    private hasTriedEntryToday: boolean = false; 
    private closeExecutedToday: boolean = false; 

    public Init() {
        this.api.setStrategyShortName("IBB Strategy");
        this.api.setStrategyDescription(
            "Initial Balance Breakout Strategy (9:30-10:30 NY) for NASDAQ. Entry verified on H1 closures (00 or 59 minute). Runs best on M30/M15."
        );
        
        this.FilterPercent = this.api.createTOptValue_number(0.55);
        this.SLRNNNAtio = this.api.createTOptValue_number(0.40);
        this.TPRatio = this.api.createTOptValue_number(0.60);
        this.MagicNumber = this.api.createTOptValue_number(987654);
        this.RiskPercent = this.api.createTOptValue_number(2.0); 

        this.api.RegOption("IBB Size Filter (%)", TOptionType.DOUBLE, this.FilterPercent);
        this.api.RegOption("SL Ratio to IBB", TOptionType.DOUBLE, this.SLRNNNAtio);
        this.api.RegOption("TP Ratio to IBB", TOptionType.DOUBLE, this.TPRatio);
        this.api.RegOption("Magic Number", TOptionType.INTEGER, this.MagicNumber);
        this.api.RegOption("Risk Percentage (%)", TOptionType.DOUBLE, this.RiskPercent); 

        this.lastBarTime = this.api.createFTODate(0);
        this.closeExecutedToday = false; 
    }

    private timeToMinute(h: number, m: number) {
        return h * 60 + m;
    }

    private closeAllPositions(): boolean {
        let closed = false;
        for (let i = this.api.GetActiveOrderCount() - 1; i >= 0; i--) {
            if (
                this.api.SelectOrder(i, 0, 0) &&
                this.api.GetOrderSymbol() === this.api.Symbol() &&
                this.api.GetOrderMagicNumber() === this.MagicNumber.value
            ) {
                const ticket = this.api.GetOrderTicket();
                if (this.api.CloseOrder(ticket)) { 
                    console.log(`[Cierre Forzado] Posición #${ticket} cerrada a las ${DAILY_CLOSE_HOUR}:${DAILY_CLOSE_MINUTE} NY.`);
                    closed = true;
                } else {
                    console.log(`[Cierre Forzado] FALLÓ el cierre de la posición #${ticket}. Error: ${this.api.GetLastError()}`);
                }
            }
        }
        return closed;
    }
    
    private placePosition(
        positionType: TTradePositionType,
        magicNumber: number = 0,
        stopLoss: number = 0,
        takeProfit: number = 0,
        entryPrice: number,
        slPoints: number 
    ) {
        
        // --- CÁLCULO DINÁMICO DEL LOTAJE (2% Riesgo) ---
        const accountBalance = this.api.GetAccountBalance(); 
        const riskAmount = accountBalance * (this.RiskPercent.value / 100); 
        
        // 1. OBTENER VALOR MONETARIO DEL PUNTO (NASDAQ)
        // Usamos la constante fija para NASDAQ, ya que las funciones PointValue/TickValue fallaron.
        const valuePerPointPerLot = NASDAQ_VALUE_PER_POINT_PER_LOT; 
        
        // 2. CÁLCULO DEL LOTAJE: Riesgo / (Distancia SL en puntos * Valor Monetario de 1 punto por lote)
        const denominator = slPoints * valuePerPointPerLot;
        
        if (denominator === 0) {
            console.log("Error de Lote: Denominador cero.");
            return;
        }

        const lotSizeValue = riskAmount / denominator;
        const finalLotSize = Math.max(0.01, Math.round(lotSizeValue * 100) / 100);

        if (finalLotSize < 0.01) {
             console.log(`LOTAJE MUY PEQUEÑO: Lote calculado ${lotSizeValue.toFixed(2)}. Riesgo ${this.RiskPercent.value}%. SL ${slPoints.toFixed(5)}. NO SE ABRE POSICIÓN.`);
             return;
        }
        
        console.log(`Calculated Lot Size: ${finalLotSize.toFixed(2)} (Risk: ${this.RiskPercent.value}%, SL Points: ${slPoints.toFixed(5)}, Point Value Used: ${valuePerPointPerLot.toFixed(2)})`);
        // ------------------------------------------

        const ticket = this.api.PlaceOrder(
            this.api.Symbol(),
            positionType,
            entryPrice, 
            finalLotSize, 
            stopLoss, 
            takeProfit,
            "IBBStrategy",
            magicNumber
        );
        if (ticket === null) {
            console.log(
                `Position ${
                    TTradePositionType[positionType]
                } FAILED with error #${this.api.GetLastError()}`
            );
        }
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

        // 2. Manejo del cambio de día y Reseteo IBB
        const currentDayOfYear = date0.dayOfYear(); 
        const prevDayOfYear = date1.dayOfYear();
        const currentYear = date0.yearOf(); 
        const prevYear = date1.yearOf();     

        if (currentDayOfYear !== prevDayOfYear || currentYear !== prevYear) {
            this.ibbHigh = 0;
            this.ibbLow = 0;
            this.finalIbbHigh = null;
            this.finalIbbLow = null;
            this.ibbRange = null;
            this.hasTriedEntryToday = false; 
            this.closeExecutedToday = false; 
            console.log("========== Nuevo Día: IBB Reiniciado ==========");
        }

        // 3. Acumulación y Detección de la Barra de Ruptura (9:30 a 10:30 NY)
        
        const barHourBroker = date1.hour();
        const barMinuteBroker = date1.minute();
        const barHourNY = barHourBroker + NY_TIMEZONE_OFFSET_HOURS;
        const barMinuteNY = barMinuteBroker;
        
        const currentTimeHourNY = date0.hour() + NY_TIMEZONE_OFFSET_HOURS;
        const currentTimeMinuteNY = date0.minute();
        
        const timeToMinute = this.timeToMinute;
        const barTimeMins = timeToMinute(barHourNY, barMinuteNY);
        const ibbStartMins = timeToMinute(IBB_START_HOUR, IBB_START_MINUTE);
        const ibbEndMins = timeToMinute(IBB_END_HOUR, IBB_END_MINUTE);

        const inIbbSession1 = barTimeMins >= ibbStartMins && barTimeMins < ibbEndMins;

        if (inIbbSession1) {
            if (this.ibbHigh === 0) {
                this.ibbHigh = high1;
                this.ibbLow = low1;
            } else {
                this.ibbHigh = Math.max(this.ibbHigh, high1);
                this.ibbLow = Math.min(this.ibbLow, low1);
            }
        }
        
        const currentTimeMins = timeToMinute(currentTimeHourNY, currentTimeMinuteNY);
        const ibbFinalizationTime = currentTimeMins === ibbEndMins;


        // 4. Aplicación del Filtro y Cálculo de Niveles Finales (Paso 2)
        if (ibbFinalizationTime) {
            
            const currentIbbRange = this.ibbHigh - this.ibbLow;
            const requiredRange = close1 * this.FilterPercent.value / 100; 
            
            if (currentIbbRange < requiredRange) {
                this.finalIbbHigh = null;
                this.finalIbbLow = null;
                this.ibbRange = null;
                console.log(`IBB Too Small (Filter ${this.FilterPercent.value}%): ${currentIbbRange.toFixed(5)} < ${requiredRange.toFixed(5)}. Oportunidad descartada.`);
                
            } else {
                this.finalIbbHigh = this.ibbHigh;
                this.finalIbbLow = this.ibbLow;
                this.ibbRange = currentIbbRange;
                console.log(`IBB Ready: Range=${this.ibbRange.toFixed(5)}, High=${this.finalIbbHigh.toFixed(5)}, Low=${this.finalIbbLow.toFixed(5)}`);
            }
        }
        
        // 5. Ejecución de la Estrategia (Entrada: 10:30 AM hasta 1:30 PM NY, SÓLO EN CIERRE H1)
        const entryExpiryMins = timeToMinute(ENTRY_EXPIRY_HOUR, ENTRY_EXPIRY_MINUTE); // 1:30 PM NY
        
        // Condición de cierre de H1 (minuto 00 o 59)
        const isHourClose = currentTimeMinuteNY === 0 || currentTimeMinuteNY === 59; 

        const inEntryWindow = currentTimeMins >= ibbEndMins && currentTimeMins < entryExpiryMins; 

        if (inEntryWindow && isHourClose && this.ibbRange !== null && !this.hasTriedEntryToday) {
            
            const range = this.ibbRange;
            const finalHigh = this.finalIbbHigh!; 
            const finalLow = this.finalIbbLow!;
            
            const entryPrice = close1; 
            const slPoints = range * this.SLRNNNAtio.value; 
            const tpPoints = range * this.TPRatio.value;   

            // Entrada Larga
            if (close1 > finalHigh) {
                const slLevel = entryPrice - slPoints; 
                const tpLevel = entryPrice + tpPoints; 

                if (tpLevel > entryPrice && slLevel < entryPrice) {
                    this.placePosition(TTradePositionType.BUY, this.MagicNumber.value, slLevel, tpLevel, entryPrice, slPoints); 
                    this.hasTriedEntryToday = true;
                } else {
                     console.log(`LONG ENTRY BLOCKED: TP/SL levels are invalid relative to Entry Price.`);
                     this.hasTriedEntryToday = true; 
                }
            }
            
            // Entrada Corta
            else if (close1 < finalLow) {
                const slLevel = entryPrice + slPoints; 
                const tpLevel = entryPrice - tpPoints; 
                
                if (slLevel > entryPrice && tpLevel < entryPrice) {
                    this.placePosition(TTradePositionType.SELL, this.MagicNumber.value, slLevel, tpLevel, entryPrice, slPoints); 
                    this.hasTriedEntryToday = true;
                } else {
                    console.log(`SHORT ENTRY BLOCKED: TP/SL levels are invalid relative to Entry Price.`);
                    this.hasTriedEntryToday = true; 
                }
            }
        }
        
        // 5.1 Regla de Expiración de Entrada (1:30 PM NY)
        if (currentTimeMins >= entryExpiryMins && !this.hasTriedEntryToday) {
            this.hasTriedEntryToday = true;
            console.log(`Ventana de entrada expirada a las 13:30 NY. No se intentará operar hoy.`);
        }
        
        // 6. Cierre Forzado de POSICIÓN (3:30 PM NY)
        const dailyCloseMins = timeToMinute(DAILY_CLOSE_HOUR, DAILY_CLOSE_MINUTE); 
        const isTimeForForcedClose = currentTimeMins === dailyCloseMins;

        if (isTimeForForcedClose && !this.closeExecutedToday) {
            
            const hasPosition = this.api.GetActiveOrderCount() > 0;
            if (hasPosition) {
                if (this.closeAllPositions()) {
                    this.closeExecutedToday = true;
                }
            } else {
                this.closeExecutedToday = true; 
                console.log(`[Cierre Forzado 15:30 NY]: No hay posiciones abiertas para cerrar.`);
            }
        }
    }
}