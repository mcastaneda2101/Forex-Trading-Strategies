import {
    FTODate,
    StrategyImplementation,
    TOptionType,
    TOptValue_number,
    TTradePositionType,
} from "forex-tester-custom-strategy-api-test";

const GOLD_VALUE_PER_POINT_PER_LOT = 100.0; 
const TF_H1 = 60; 

export default class GoldBreakoutStrategy extends StrategyImplementation {
    // Definición de parámetros
    public RiskMoney!: TOptValue_number;
    public MagicNumber!: TOptValue_number;
    public DonchianPeriod!: TOptValue_number;
    public GannPeriod!: TOptValue_number;
    public ATRPeriod!: TOptValue_number;
    public BarsToHold!: TOptValue_number; 
    public BarsToExpireSignal!: TOptValue_number;

    private lastBarTime!: FTODate;
    private pendingEntryPrice: number = 0;
    private pendingSL: number = 0;
    private signalAge: number = 0; 
    private activeTicket: number = -1;
    private barsActive: number = 0;

    public Init() {
        this.api.setStrategyShortName("Gold_Robust_V5");
        
        // Inicialización de valores por defecto
        this.RiskMoney = this.api.createTOptValue_number(200.0);
        this.MagicNumber = this.api.createTOptValue_number(123456);
        this.DonchianPeriod = this.api.createTOptValue_number(51);
        this.GannPeriod = this.api.createTOptValue_number(5);
        this.ATRPeriod = this.api.createTOptValue_number(95);
        this.BarsToHold = this.api.createTOptValue_number(5); 
        this.BarsToExpireSignal = this.api.createTOptValue_number(10); 

        // Registro de opciones para que sean VISIBLES en el panel
        this.api.RegOption("1. Riesgo Fijo $", TOptionType.DOUBLE, this.RiskMoney);
        this.api.RegOption("2. Magic Number", TOptionType.INTEGER, this.MagicNumber);
        this.api.RegOption("3. Periodo Donchian", TOptionType.INTEGER, this.DonchianPeriod);
        this.api.RegOption("4. Periodo Gann (Low)", TOptionType.INTEGER, this.GannPeriod);
        this.api.RegOption("5. Periodo ATR (SL)", TOptionType.INTEGER, this.ATRPeriod);
        this.api.RegOption("6. Velas para Cierre", TOptionType.INTEGER, this.BarsToHold);
        this.api.RegOption("7. Velas Expira Señal", TOptionType.INTEGER, this.BarsToExpireSignal);

        this.lastBarTime = this.api.createFTODate(0);
    }

    private browserLog(msg: string) {
        if (typeof window !== 'undefined' && window.console) {
            window.console.log(`[GOLD-SYSTEM] ${msg}`);
        }
    }

    public OnTick() {
        const currentTime = this.api.Time(0);
        const isNewBar = currentTime.valueOf() !== this.lastBarTime.valueOf();

        // --- A. DETECTOR DE NUEVA VELA (PASO CRÍTICO) ---
        // Incrementamos contadores antes que cualquier otra lógica
        if (isNewBar) {
            this.lastBarTime = currentTime;
            
            if (this.activeTicket !== -1) {
                this.barsActive++;
                this.browserLog(`⏳ Vela #${this.barsActive} para la orden activa.`);
            }
            if (this.pendingEntryPrice > 0) {
                this.signalAge++;
                this.browserLog(`⏱️ La señal pendiente tiene ${this.signalAge} velas de edad.`);
            }
        }

        // --- B. GESTIÓN DE ORDEN ACTIVA ---
        if (this.activeTicket !== -1) {
            let stillOpen = false;
            // Verificamos si nuestra orden sigue en el mercado
            for (let i = 0; i < this.api.GetActiveOrderCount(); i++) {
                if (this.api.SelectOrder(i, 0, 0) && this.api.GetOrderTicket() === this.activeTicket) {
                    stillOpen = true;
                    break;
                }
            }

            if (stillOpen) {
                // Si llegamos al conteo de velas, cerramos
                if (this.barsActive >= this.BarsToHold.value) {
                    this.api.CloseOrder(this.activeTicket);
                    this.browserLog(`⏰ CIERRE: Se cumplieron las ${this.barsActive} velas configuradas.`);
                    this.activeTicket = -1;
                    this.barsActive = 0;
                }
                return; // Mientras haya orden, no buscamos nuevas entradas
            } else {
                // Si la orden ya no está (tocó SL o TP manual), reseteamos
                this.activeTicket = -1;
                this.barsActive = 0;
            }
        }

        // --- C. GESTIÓN DE SEÑAL PENDIENTE ---
        if (this.pendingEntryPrice > 0) {
            if (this.signalAge >= this.BarsToExpireSignal.value) {
                this.pendingEntryPrice = 0;
                this.browserLog("🗑️ Señal descartada: superó el tiempo límite.");
            } else if (this.api.Close(0) >= this.pendingEntryPrice) {
                // Ejecución por ruptura
                const distance = Math.abs(this.pendingEntryPrice - this.pendingSL);
                if (distance > 0) {
                    let lot = this.RiskMoney.value / (distance * GOLD_VALUE_PER_POINT_PER_LOT);
                    lot = Math.max(0.01, Math.round(lot * 100) / 100);

                    const ticket = this.api.PlaceOrder(this.api.Symbol(), TTradePositionType.BUY, this.api.Close(0), lot, this.pendingSL, 0, "Gold", this.MagicNumber.value);
                    
                    if (ticket !== null) {
                        this.activeTicket = ticket;
                        this.barsActive = 0;
                        this.pendingEntryPrice = 0;
                        this.browserLog(`🚀 ENTRADA: Ticket #${ticket} | Lote: ${lot}`);
                    }
                }
                return;
            }
        }

        // --- D. CÁLCULO DE NUEVA SEÑAL (PULLBACK) ---
        // Solo calculamos si no hay orden y no hay señal pendiente activa
        if (this.activeTicket === -1 && this.pendingEntryPrice === 0 && isNewBar) {
            let lowSum = 0;
            for (let i = 1; i <= this.GannPeriod.value; i++) lowSum += this.api.iLow(this.api.Symbol(), TF_H1, i);
            const gann = lowSum / this.GannPeriod.value;

            let dHigh = 0;
            for (let i = 1; i <= this.DonchianPeriod.value; i++) {
                const h = this.api.iHigh(this.api.Symbol(), TF_H1, i);
                if (h > dHigh) dHigh = h;
            }

            if (this.api.iLow(this.api.Symbol(), TF_H1, 1) < gann && dHigh > this.api.Close(0)) {
                let trSum = 0;
                for (let i = 1; i <= this.ATRPeriod.value; i++) {
                    const h = this.api.iHigh(this.api.Symbol(), TF_H1, i);
                    const l = this.api.iLow(this.api.Symbol(), TF_H1, i);
                    const pc = this.api.iClose(this.api.Symbol(), TF_H1, i + 1);
                    trSum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
                }
                this.pendingEntryPrice = dHigh;
                this.pendingSL = dHigh - (trSum / this.ATRPeriod.value);
                this.signalAge = 0;
                this.browserLog(`🎯 SEÑAL DETECTADA: Esperando ruptura en ${dHigh.toFixed(2)}`);
            }
        }
    }
}