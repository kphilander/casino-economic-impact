# Offline rebuild from the exported state tables. Keep QCEW diagnostic columns.
library(jsonlite)
io <- function(ab) fromJSON(paste0("webapp/src/data/io/", ab, ".json"))
nat <- io("national")
safe <- function(v) { v[!is.finite(v)] <- 0; v }
refresh <- function(file) {
  x <- read.csv(file, stringsAsFactors = FALSE)
  for (ab in unique(x$Abbrev)) {
    s <- io(ab)
    D <- safe(sweep(s$make, 2, s$commodityOutput, "/"))
    B <- safe(sweep(s$use, 2, s$industryOutput, "/"))
    L <- solve(diag(nrow(D)) - D %*% B)
    p <- s$pce
    p[nat$commodities == "Other"] <- 0
    h <- D %*% p * (s$householdSpending$share * sum(s$pce) / (sum(p) * s$pceAll))
    c1 <- safe(s$compensation / s$industryOutput)
    jobs <- safe(s$jobs2023 * 1e6 / s$output2023)
    W <- rbind(Output = rep(1, length(c1)), VA = safe((s$compensation+s$topi+s$gos)/s$industryOutput),
               Wage = c1, Tax = safe(s$topi/s$industryOutput),
               Jobs_Per_1M_Output = jobs, FTE_Per_1M_Output = jobs * nat$ftePerJob)
    # Closed inverse via rank-one update, independent of the browser's augmented solve.
    delta <- (L %*% h) %*% (c1 %*% L) / as.numeric(1 - c1 %*% L %*% h)
    for (i in which(x$Abbrev == ab)) {
      j <- match(x$Sector[i], nat$industries$code)
      for (k in c("I", "II")) {
        v <- W %*% (if (k == "I") L[,j] else L[,j]+delta[,j])
        x[i, paste0("Type_", k, "_", rownames(W))] <- as.list(as.numeric(v))
        x[i, paste0("Type_", k, "_Emp_Mult")] <- v[5]/W[5,j]
        x[i, paste0("Type_", k, "_FTE_Mult")] <- v[6]/W[6,j]
        x[i, paste0("Jobs_Per_1M_GDP_Type", k)] <- v[5]/v[2]
      }
      x[i,c("Direct_VA_Coef","Direct_Wage_Coef","Direct_Tax_Coef")] <- as.list(W[2:4,j])
      x$VA_M[i] <- x$Industry_Output_M[i]*W[2,j]
      x$Direct_Jobs_Per_1M_Output[i] <- jobs[j]
      x$Direct_FTE_Per_1M_Output[i] <- W[6,j]
      x$FTE_Per_Job[i] <- nat$ftePerJob[j]
      x$FTE_Coef[i] <- x$Emp_Coef[i]*nat$ftePerJob[j]
      for (effect in c("Indirect","Induced")) {
        inc <- W %*% (if (effect == "Indirect") L[,j]-diag(nrow(L))[,j] else delta[,j])
        x[i,paste0(effect,c("_Emp_Coef","_FTE_Coef"))] <- as.list(inc[5:6]/inc[2])
      }
    }
  }
  stopifnot(all(is.finite(x$Type_II_Output)))
  write.csv(x,file,row.names=FALSE)
  x
}
emp <- refresh("employment_multipliers_2023.csv")
emp <- rbind(emp, refresh("construction_multipliers_2023.csv"))
write.csv(emp[names(read.csv("state_multipliers_with_tax.csv"))],"state_multipliers_with_tax.csv",row.names=FALSE)
for (script in c("generate_complete_multipliers.R","13b_property_type_multipliers.R",
                 "14_online_gambling_multipliers.R","generate_multipliers_json.R")) {
  stopifnot(system2(file.path(R.home("bin"), "Rscript"), script) == 0)
}
