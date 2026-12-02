import React, { useEffect, useRef, useState } from 'react'
import { PanelProps } from '@grafana/data'
import { EmptyState } from './emptyState'
import { SelectModel } from './step1_SelectModel'
import { ImportData } from './step2_ImportData'
import { ModifyData } from './step3_ModifyData'
import { ModifyTimeSeries } from './step3_ModifyTimeSeries'
import { PredictModel } from './step4_PredictModel'
import { ExportData } from './step5_ExportData'
import { Context, getMessagesByLanguage, isTimeSeriesModel, tagsToString } from 'utils/utils'
import { IContext, IDataCollection, IExtraCalc, IFormat, IModel, Options } from 'utils/types'
import { Steps } from 'utils/constants'
import { locationService } from '@grafana/runtime'
import { saveVariableValue } from 'utils/datasources/grafana'
import { ModelDefault } from 'utils/default'
import log, { setLogLevel } from 'utils/logger'
import { collectMissingLibraryEntries } from 'utils/datasources/modelTransfer'


interface Props extends PanelProps<Options> { }

export const Main: React.FC<Props> = ({ options, data, width, height, replaceVariables, onOptionsChange, eventBus }) => {

  const [actualStep, setActualStep] = useState<Steps>(Steps.step_1)
  const [selectedModel, setSelectedModel] = useState<IModel>()
  const [collections, setCollections] = useState<IDataCollection[]>([])
  const [currentCollIdx, setCurrentCollIdx] = useState<number | undefined>(undefined)

  const hasModels = (options.models ?? []).length > 0

  const contextData: IContext = {
    actualStep: actualStep,
    setActualStep: setActualStep,
    replaceVariables: replaceVariables,
    messages: getMessagesByLanguage(options.language),
    height: height,
    width: width,
    options: options
  }

  const addCollection = (newCollection: IDataCollection) => {
    const newIdx = collections.length
    setCurrentCollIdx(newIdx)
    setCollections([...collections, newCollection])
  }

  const deleteCollection = (id: string) => {
    const idx = collections.findIndex((col) => col.id === id)
    if (idx >= 0) {
      setCurrentCollIdx(undefined)
      const updatedCollections: IDataCollection[] = [...collections]
      updatedCollections.splice(idx, 1)
      setCollections(updatedCollections)
      if (updatedCollections.length > 0) setCurrentCollIdx(updatedCollections.length - 1)
    }
  }

  const updateCollection = (updatedCollection: IDataCollection) => {
    const idx = collections.findIndex((col) => col.id === updatedCollection.id)
    if (idx >= 0) {
      const updatedCollections = [...collections]
      updatedCollections[idx] = updatedCollection
      setCollections(updatedCollections)
    }
  }

  const updateAllCollection = (allCollections: IDataCollection[]) => {
    setCollections([...allCollections])
  }

  useEffect(() => {
    //console.log(data)
  }, [data])

  useEffect(() => {
    //console.log('currentCollIdx', currentCollIdx)
  }, [currentCollIdx])

  // Without models there is nothing to select: drop the state of a model that may have just been deleted
  useEffect(() => {
    if (!hasModels) {
      setSelectedModel(undefined)
      setCollections([])
      setCurrentCollIdx(undefined)
      setActualStep(Steps.step_1)
    }
  }, [hasModels])

  useEffect(() => {
    // Without models the variables must not be written (the names would be empty or undefined)
    if (!hasModels) {
      return
    }
    const activeQueryVariable = options.activeQuery
    const hasActiveQueryVariable = activeQueryVariable !== undefined && activeQueryVariable !== ""
    if (selectedModel !== undefined) {
      saveVariableValue(locationService, selectedModel.varTags, tagsToString(selectedModel.tags, selectedModel.formatTags))
      if (hasActiveQueryVariable) saveVariableValue(locationService, activeQueryVariable, selectedModel.queryId)
    } else {
      saveVariableValue(locationService, ModelDefault.varTags, "")
      if (hasActiveQueryVariable) saveVariableValue(locationService, activeQueryVariable, "")
    }
  }, [selectedModel])

  // The library reconciliation below must only react to real edits of the library (e.g. a format deleted in the
  // Formats section). On mount, or when the library is first created, a reference missing from the library belongs
  // to an imported model that the library sync (last effect) has to add, so it must not be cleared here.
  const previousFormatsRef = useRef(options.formats)
  const previousExtraCalcsRef = useRef(options.extraCalcs)

  useEffect(() => {
    const formats = options.formats
    const previousFormats = previousFormatsRef.current
    previousFormatsRef.current = formats
    if (formats === undefined || previousFormats === undefined || previousFormats === formats) {
      return
    }
    (options.models ?? []).forEach((model: IModel) => {
      if (model.format) {
        model.format = formats.find((v: IFormat) => v.id === model.format?.id)
      }
    })
  }, [options.formats])

  useEffect(() => {
    const extraCalcs = options.extraCalcs
    const previousExtraCalcs = previousExtraCalcsRef.current
    previousExtraCalcsRef.current = extraCalcs
    if (extraCalcs === undefined || previousExtraCalcs === undefined || previousExtraCalcs === extraCalcs) {
      return
    }
    (options.models ?? []).forEach((model: IModel) => {
      const calcs = model.extraCalc ? (Array.isArray(model.extraCalc) ? model.extraCalc : [model.extraCalc]) : [];
      model.extraCalc = calcs
        .map((o: IExtraCalc) => {
          const match = extraCalcs.find((v: IExtraCalc) => v.id === o.id);
          if (!match) {
            log.warn(
              `[Main] Reference mismatch detected: ExtraCalc ID "${o.id}" in model "${model.id || 'unknown'}" could not be resolved against current options. The orphaned reference has been removed to maintain data integrity.`
            );
          }
          return match;
        })
        .filter((item): item is IExtraCalc => !!item);
    })
  }, [options.extraCalcs])

  // Models imported from a file may embed formats / extra calcs that are not in the library yet. The model editor
  // cannot write other options, so the panel adds them to the library here (idempotent: nothing is missing afterwards).
  useEffect(() => {
    const missing = collectMissingLibraryEntries(options.models ?? [], options.formats ?? [], options.extraCalcs ?? [])
    if (missing.formats.length === 0 && missing.extraCalcs.length === 0) {
      return
    }
    log.info('[Main] Adding formats and extra calculations embedded in models to the library', {
      formats: missing.formats.map((f) => f.id),
      extraCalcs: missing.extraCalcs.map((c) => c.id)
    })
    onOptionsChange({
      ...options,
      formats: [...(options.formats ?? []), ...missing.formats],
      extraCalcs: [...(options.extraCalcs ?? []), ...missing.extraCalcs]
    })
  }, [options.models, options.formats, options.extraCalcs])

  useEffect(() => {
    setLogLevel(options.logLevel)
  }, [options.logLevel])

  if (!hasModels) {
    return <Context.Provider value={contextData}>
      <EmptyState />
    </Context.Provider>
  }

  return <Context.Provider value={contextData}>
    <div className="containerType scrollMain" style={{ width: width, height: height - 10, padding: '10px', paddingBottom: '0px' }} >
      <div className="main-grid" style={{ height: '100%', paddingBottom: '0px' }}>
        <div className="item-0">
          <div style={{ marginBottom: '10px' }}>
            <SelectModel models={options.models} setModel={setSelectedModel} />
          </div>
          <div style={{ marginBottom: '0px' }}>
            <ImportData model={selectedModel} collections={collections} addCollection={addCollection} data={data} eventBus={eventBus} />
          </div>
          <div className="export-1" style={{ marginBottom: '10px', marginTop: '10px' }}>
            <ExportData model={selectedModel} collections={collections} currentCollection={(currentCollIdx !== undefined && currentCollIdx < collections.length) ? collections[currentCollIdx] : undefined} />
          </div>
        </div>
        <div className="item-1" id='id-item-1'>
          {isTimeSeriesModel(selectedModel)
            ? <ModifyTimeSeries model={selectedModel} collections={collections} deleteCollection={deleteCollection} updateCollection={updateCollection} currentCollIdx={currentCollIdx} setCurrentCollIdx={setCurrentCollIdx} />
            : <ModifyData model={selectedModel} collections={collections} deleteCollection={deleteCollection} updateCollection={updateCollection} currentCollIdx={currentCollIdx} setCurrentCollIdx={setCurrentCollIdx} />}
        </div>
        <div className="item-2">
          <PredictModel model={selectedModel} collections={collections} updateCollections={updateAllCollection} currentCollIdx={currentCollIdx} data={data} />
        </div>
        <div className="item-3">
          <ExportData model={selectedModel} collections={collections} currentCollection={(currentCollIdx !== undefined && currentCollIdx < collections.length) ? collections[currentCollIdx] : undefined} />
        </div>
      </div>
    </div>
  </Context.Provider>
}

