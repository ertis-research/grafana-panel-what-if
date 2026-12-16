# Changelog

## 1.8.1 (2026-12-16)

- Value limits and binary tags now also apply to single instant (non time series) models.
- Time series modifiers: the range can also be chosen with two dates (every point between them, both ends included).
- The value increment of a tag now requires Min and Max (otherwise it is not saved).

## 1.8.0 (2026-12-15)

- Optional value limits (min/max/value increment) and binary two-value tags for time series models.
- Time series: the active line can be changed after predicting, to inspect the lines.

## 1.7.2 (2026-12-02)

- Added a _Name_ field to tags; _Description_ is now an optional text shown on hover. Existing tags keep their text as the name.
- Tags are searched by ID and name.
- Time series lines are labelled with the tag name (or the ID if it has none).

## 1.7.1 (2026-12-02)

- Added a getting started screen when the panel has no models, instead of failing.
- Added the _Allow future dates_ option per model (disabled by default), with an optional _Max future time_ limit (e.g. `11M`).
- Fixed the missing column error shown when a time series query returns no data.
- Fixed imported models losing their format and extra calculations.
- Releases are now published automatically when the version is raised.

## 1.7.0 (2026-12-01)

- Added time series models: interactive editing, line modifiers, comparison chart and CSV import/export.
- Added import and export of models as JSON (credentials are never exported).
- The _Add new model_ form keeps its changes when collapsed, and the model editor is fully translated.
- Fixed models losing their extra calculations when edited and saved.

## 1.6.3 (2026-07-09)

- Added an option to hide tags from the data list.
- The X-axis can show real tag values when the plot has a single tag.
- Model configuration tabs are closed by default.

## 1.6.2 (2026-07-07)

- Added preprocess and scaler settings for each individual model connection.
- Fixed new values not being shown in multi-model setups without default data.

## 1.6.1 (2026-06-25)

- Improved the tooltips of the results chart.
- CSV export now includes the data of all models.
- Fixed `NaN` errors when the mean of a tag is 0, and a bug that prevented exporting to CSV.

## 1.6.0 (2026-06-23)

- Added multi-model support, with a chart that compares all of them.
- Added secure HTTP connections through the Infinity datasource (it must be installed and configured).

## 1.5.0 (2026-03-17)

- **Breaking:** extra calculation tags are now a list. Their previous configuration is removed and must be set again.
- Models can have several extra calculations, and each iteration can modify several tags.
- Models can be named and reordered.
- _Predict_ only runs on the active collection, and running tasks can be cancelled.
- Improved error messages.
- Fixed numeric values in date fields and the maximum number of iterations of extra calculations.

## 1.4.0 (2025-11-12)

- Models can be copied and hidden in the configuration.
- Formats accept `$tag` inside the "for each tag" template.
- Added the query name setting, a configurable log level and more logs.
- Fixed missing variable types (text box and custom) in the selectors and an overlapping delete button.

## 1.3.4 (2024-12-13)

- Data can be imported by selecting only a date, without time.

## 1.3.3 (2024-10-29)

- Added custom subtitles to the result of extra calculations.
- Dynamic fields of extra calculations have types (number, text, date), and more variables are available.

## 1.3.2 (2024-10-16)

- Extra calculations can take the value before or after the preprocess.
- Fields in the modify data step can be read-only.

## 1.3.1 (2024-10-01)

- Renamed the _Steps_ label to _Delta_.

## 1.3.0 (2024-09-19)

- Added data import by date and time range.
- Extra calculations are faster thanks to parallel requests, and accept more dynamic fields.

## 1.2.1 (2024-09-17)

- Maintenance release.

## 1.2.0 (2024-09-05)

- Added extra calculations (recursive calculations that use the model).

## 1.1.0 (2024-08-01)

- Added `$each` to the formats.
- Fixed models not using the updated version of their format.

## 1.0.1 (2024-04-16)

- Maintenance release.

## 1.0.0 (2024-04-16)

- Initial release.
