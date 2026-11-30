import pandas as pd
pd.set_option("display.width", 250); pd.set_option("display.max_columns", 60)
df = pd.read_parquet("trips_sample_joined.parquet")
print(df.shape)
print(df.dtypes)
print(df.head(3).T)
print(df.isna().sum()[lambda s: s > 0])
print(df.describe().T[["min", "50%", "max"]])